/**
 * Команды мира, которые одновременно меняют время, положение партии и экран игры.
 * Вход с карты начинается в actions.synchronizeRegion. Переходы между POI и выход
 * из них проходят через relocateToPoiDraft и returnToRegionDraft. Все эти пути
 * проводят игровое время через advanceTimeDraft в той же транзакции.
 */
import { START_DATE } from '@/constants';
import { REGION_MAP_DEFINITIONS } from '@/data/initial/regions';
import { REGION_POI_ENTRY_COST } from '@/data/region.rules';
import { nextSleepEnd, restingStaminaRecovery } from '@/systems/characters/stamina';
import { TraitEffectManager } from '@/systems/effects/traitEffectManager';
import { clearDailyInteractionMemory } from '@/systems/interaction/dailyMemory';
import {
  endInteraction,
  finishInteractionStep,
  getInteractionForPlayerChoice,
  startPoiInteraction,
} from '@/systems/interaction/interactionState';
import { resolveInteractionNavigation } from '@/systems/interaction/resolveOptions';
import { tickQuestTimers } from '@/systems/quest/questTimers';
import { isBattleParticipant } from '@/systems/region/groupBattle';
import { regionEntry } from '@/systems/region/movement';
import { scoutRegionPois } from '@/systems/region/playerScouting';
import { createRegionPois, createRegionRuntime } from '@/systems/region/snapshot';
import { resetGameRng } from '@/systems/rolls/rng';
import type { TravelResult } from '@/systems/travel/travelManager';
import { TravelManager } from '@/systems/travel/travelManager';
import { bootstrapNewGame } from '@/systems/world/newGameBootstrap';
import { canEnterPoi, resolvePoiEntryBlock } from '@/systems/world/poiEntry';
import {
  applyRegionSnapshotDraft,
  catchUpRegionDraft,
  prepareRegionDraft,
  reconcileRegionOrders,
} from '@/systems/world/regionSimulation';
import { advanceWorldTime, isValidTimeAdvance } from '@/systems/world/timeProgression';
import type { CombatResult } from '@/types/combat.types';
import type { EffectLog } from '@/types/logs.types';
import type {
  RegionEntryCommand,
  RegionInterceptCommand,
  RegionRuntimeMap,
  RegionSimulation,
  RegionWorldCommand,
} from '@/types/region.types';
import type { ToD, Weather } from '@/types/world.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';
import { isCellNode } from '@/types/worldNode.types';
import { getNextTimeOfDayStart, resolveTimeOfDay } from '@/utils/timeOfDay';

import type { GameSlice } from '../types';
import type { StoreState } from '../useGameState';
import { characterDraft } from './characters';
import { occupancyDraft } from './occupancy';
import { poiDraft } from './poi';
import { traitsDraft } from './traits';
import { openScreenDraft } from './ui';

type RegionSyncResult = 'leftMap' | 'groupDiscovered' | 'synced';

export interface WorldSlice {
  currentTime: number;
  weather: Weather;
  regions: RegionRuntimeMap;
  actions: {
    synchronizeRegion: (
      simulation: RegionSimulation,
      command?: RegionWorldCommand,
    ) => RegionSyncResult;
    /** Собирает мир новой игры и запускает её одной транзакцией. */
    startNewGame: () => void;
    endBattle: (combatResult: CombatResult) => Record<string, EffectLog[]>;
    changeTime: (minutes: number) => void;
    travelToPoi: (targetPoiId: string) => void;
    restUntilMorning: () => void;
    restForMinutes: (minutes: number) => void;
  };
}

// Селектор для вычисляемого времени суток
export const worldSelectors = {
  selectTimeOfDay: (state: StoreState): ToD => resolveTimeOfDay(state.world.currentTime),
};

/**
 * Один дневной тик на draft.
 *
 * Порядок зафиксирован контрактом и выполняется для каждой пересечённой
 * границы календарного дня:
 *
 * 1. дневные эффекты POI и сроки жизни;
 * 2. эффекты истёкших таймеров стадий и квестов;
 * 3. удаление помеченных POI, кроме занятого пути партии;
 * 4. очистка дневной памяти Actions и Interceptors.
 *
 * Вложенных `set` здесь нет — весь тик остаётся одной транзакцией.
 */
function runDayTickDraft(state: StoreState) {
  const traitEffects = traitsDraft.collectDayPassEffects(state);
  TraitEffectManager.processTraitEffects(traitEffects, { state });

  poiDraft.runDayPass(state);

  tickQuestTimers(state);

  poiDraft.sweepPendingRemovals(state);

  // Дневная память очищается целиком, в том числе при активном взаимодействии.
  clearDailyInteractionMemory(state);
}

/**
 * Перед дневными эффектами доводит все посещённые регионы до полуночи. Если игрок
 * разговаривает с отрядом, тот должен дождаться окончания встречи, даже когда партия
 * уже вышла из POI, но ещё тратит время на выход.
 */
function synchronizeMidnightRegions(state: StoreState, leavingPoiId?: string): void {
  const position = state.poiSlice.pois[state.party.currentPartyPosition];
  const heldPoiId = isCellNode(position) ? leavingPoiId : outerPoi(state, position).id;
  for (const cellId of Object.keys(state.world.regions)) {
    catchUpRegionDraft(state, cellId, cellId === position.rootCellId ? heldPoiId : undefined);
  }
}

/**
 * Проводит каждую пересечённую полночь по порядку. Например, потери ночного боя
 * должны попасть в мир до пополнения отряда на базе и отправки новых патрулей.
 */
function advanceTimeDraft(state: StoreState, minutes: number, leavingPoiId?: string) {
  const { newTime, daysPassed, oldTimeSlotIndex, newTimeSlotIndex } = advanceWorldTime(
    state.world.currentTime,
    minutes,
  );

  for (let i = 0; i < daysPassed; i++) {
    state.world.currentTime = getNextTimeOfDayStart(state.world.currentTime, 'late_night');
    synchronizeMidnightRegions(state, leavingPoiId);
    runDayTickDraft(state);
  }
  state.world.currentTime = newTime;

  // Occupancy разрешается однократно и только для конечного time slot: промежуточные
  // раскладки игрок не видит, а дневные тики до этого момента могли удалить POI.
  if (oldTimeSlotIndex !== newTimeSlotIndex || daysPassed > 0) {
    occupancyDraft.refreshOccupancy(state);
  }
}

function passTimeDraft(state: StoreState, minutes: number, activity: 'wait' | 'rest') {
  const start = state.world.currentTime;
  if (state.interactionSlice.pendingTransition || !isValidTimeAdvance(start, minutes)) return;
  advanceTimeDraft(state, minutes);
  if (activity === 'rest') {
    const recovered = restingStaminaRecovery((state.world.currentTime - start) / 60_000);
    for (const memberId of state.party.activeIds) {
      characterDraft.changeStamina(state, memberId, recovered);
    }
  }
  finishInteractionStep(state);
}

/** Поднимается от комнаты или другой вложенной сцены до точки на карте региона. */
function outerPoi(state: StoreState, node: NonCellPoiNode): NonCellPoiNode {
  let poi = node;
  while (poi.parentId !== poi.rootCellId) {
    poi = state.poiSlice.pois[poi.parentId] as NonCellPoiNode;
  }
  return poi;
}

function movePartyDraft(state: StoreState, targetPoiId: string): void {
  endInteraction(state);
  poiDraft.processCurrentPoiExit(state);
  // refreshOccupancy и дневной тик учитывают уже занятый путь назначения.
  state.party.currentPartyPosition = targetPoiId;
}

/** Пока партия была внутри POI, цель могла погибнуть или вступить в бой. */
function prepareRelocation(
  state: StoreState,
  previous: NonCellPoiNode,
  destination: NonCellPoiNode,
  targetPoiId: string,
): boolean {
  catchUpRegionDraft(state, previous.rootCellId, previous.id);
  const region = state.world.regions[destination.rootCellId];
  if (!region) return true; // При первом посещении симуляция региона ещё не запускалась.
  if (destination.rootCellId !== previous.rootCellId) {
    catchUpRegionDraft(state, destination.rootCellId);
  }
  return (
    Boolean(state.poiSlice.pois[targetPoiId]) &&
    !isBattleParticipant(region.activeBattles, destination.id)
  );
}

/** Возврат в свою клетку использует сохранённый контакт и не требует нового назначения. */
function resolveRelocation(state: StoreState, targetPoiId: string) {
  const source = state.poiSlice.pois[state.party.currentPartyPosition];
  const previous = isCellNode(source) ? undefined : outerPoi(state, source);
  if (previous?.rootCellId === targetPoiId) return;

  const target = state.poiSlice.pois[targetPoiId];
  const cellId = target.rootCellId;
  const map = REGION_MAP_DEFINITIONS[cellId];
  if (!map)
    throw new Error('Cannot relocate to ' + targetPoiId + ' without a region map for ' + cellId);

  if (isCellNode(target)) throw new Error('Entering another cell requires enterRegion: ' + cellId);

  const destination = outerPoi(state, target);
  // При входе с карты и между вложенными сценами сохраняется точка контакта.
  const departure = previous?.id === destination.id ? undefined : previous;
  return { cellId, destination, departure };
}

function arriveDraft(state: StoreState, targetPoiId: string, durationMinutes: number) {
  movePartyDraft(state, targetPoiId);
  advanceTimeDraft(state, durationMinutes);
  occupancyDraft.ensurePoiOccupancy(state, targetPoiId);
  const cellId = state.poiSlice.pois[targetPoiId].rootCellId;
  state.world.regions[cellId] ??= createRegionRuntime(state.world.currentTime);
  state.party.regionActivity = null;
}

/** Въезд выбирает переход, в том числе при повторном посещении карты. */
function enterRegionDraft(
  state: StoreState,
  { cellId, entry }: RegionEntryCommand,
  duration = 0,
): boolean {
  const map = REGION_MAP_DEFINITIONS[cellId];
  const gate = map && regionEntry(map, entry);
  if (!gate) return false;

  // При сюжетном переносе досчитываем визит. Открытая карта уже передала свой снимок.
  const source = state.poiSlice.pois[state.party.currentPartyPosition];
  if (!isCellNode(source)) catchUpRegionDraft(state, source.rootCellId, outerPoi(state, source).id);
  arriveDraft(state, cellId, duration);
  state.party.regionPosition = { ...gate };
  prepareRegionDraft(state, cellId);
  state.ui.currentScreen = 'regionMap';
  return true;
}

/** Завершает посещение и открывает выбранный узел на момент прибытия. */
function relocateToPoiDraft(state: StoreState, targetPoiId: string, durationMinutes = 0): void {
  const plan = resolveRelocation(state, targetPoiId);
  if (
    !plan ||
    (plan.departure && !prepareRelocation(state, plan.departure, plan.destination, targetPoiId))
  ) {
    returnToRegionDraft(state, durationMinutes);
    return;
  }
  const { cellId, destination, departure } = plan;
  arriveDraft(state, targetPoiId, durationMinutes);
  if (departure) {
    catchUpRegionDraft(state, cellId, destination.id);
    // validateRegionMaps требует позицию для каждого прямого ребёнка клетки с картой.
    state.party.regionPosition = { ...destination.regionPosition! };
  }
  startPoiInteraction(state);
  state.ui.currentScreen = 'poiView';
}

function travelToPoiDraft(
  state: StoreState,
  targetPoiId: string,
  travel: TravelResult,
  timeOverride?: number,
): void {
  for (const memberId of state.party.activeIds) {
    characterDraft.changeStamina(state, memberId, -travel.staminaCost);
  }
  relocateToPoiDraft(state, targetPoiId, timeOverride ?? travel.timeCost);
}

/**
 * Переносит в мир изменения, накопленные RegionController с последней синхронизации.
 * Сначала сохраняем отряды, бои и время последнего шага региона. Иначе при переходе
 * через полночь advanceTimeDraft повторно рассчитает уже сыгранные минуты.
 */
function commitRegionDraft(state: StoreState, simulation: Readonly<RegionSimulation>): void {
  const region = applyRegionSnapshotDraft(state, simulation);
  state.party.regionPosition = { ...simulation.partyPosition };
  state.party.regionActivity = structuredClone(simulation.partyActivity);
  state.party.travelMode = simulation.travelMode;

  // К моменту тика путь и отдых уже завершены. Дневные эффекты видят итоговый запас.
  for (const { id, stamina } of simulation.members) state.characters.byId[id].stamina = stamina;
  advanceTimeDraft(state, (simulation.currentTime - state.world.currentTime) / 60_000);
  reconcileRegionOrders(state, region);
}

/** После мирового тика на карте доступны только свободные прямые дети текущей клетки. */
function freeMapPoi(state: StoreState, id: string) {
  const cellId = state.party.currentPartyPosition;
  const poi = state.poiSlice.pois[id];
  if (poi?.parentId !== cellId) return;
  // Синхронизация запущена на карте с уже созданным регионом.
  const region = state.world.regions[cellId]!;
  if (!isBattleParticipant(region.activeBattles, id)) return poi;
}

/** Подтверждение относится к конкретным выходу и въезду на двух картах. */
function crossRegionDraft(state: StoreState, command: RegionEntryCommand): RegionSyncResult {
  const { currentPartyPosition, regionPosition, regionActivity } = state.party;
  if (command.cellId === currentPartyPosition || regionActivity) return 'synced';
  // Синхронизацию вызывает контроллер открытой карты.
  const source = REGION_MAP_DEFINITIONS[currentPartyPosition]!;
  if (!regionEntry(source, regionPosition)) return 'synced';
  return enterRegionDraft(state, command) ? 'leftMap' : 'synced';
}

/** Контакт подтверждён картой. После мирового тика вход мог стать недоступен. */
function enterPoiFromRegionDraft(state: StoreState, targetPoiId: string): boolean {
  if (!freeMapPoi(state, targetPoiId) || !canEnterPoi(state, targetPoiId)) return false;
  enterRegionContactDraft(state, targetPoiId);
  return true;
}

function enterRegionContactDraft(state: StoreState, targetPoiId: string): void {
  travelToPoiDraft(state, targetPoiId, { canTravel: true, ...REGION_POI_ENTRY_COST });
}

/** Контакт установлен симуляцией. Мировой тик мог удалить или закрыть любого из преследователей. */
function interceptDraft(
  state: StoreState,
  simulation: RegionSimulation,
  { poiIds, scoutDue }: RegionInterceptCommand,
): RegionSyncResult {
  const attacker = poiIds.find((id) => {
    const poi = freeMapPoi(state, id);
    return poi && !poi.pendingRemoval && !resolvePoiEntryBlock(state, id);
  });
  if (attacker)
    (state.poiSlice.pois[attacker] as NonCellPoiNode).details.discoveryState = 'revealed';

  // Совпавшая разведка видит уже обновлённый состав и не тратит бросок на нападающего.
  if (scoutDue) {
    const cellId = state.party.currentPartyPosition;
    // Перехват возможен только на активной карте с runtime. Дневной тик мог прервать бой.
    const region = state.world.regions[cellId]!;
    const pois = createRegionPois(state, cellId, region.activeBattles);
    const pause = scoutRegionPois({
      pois,
      scout: simulation.scout,
      partyPosition: simulation.partyPosition,
      activeBattles: region.activeBattles,
    });
    for (const [id, snapshot] of Object.entries(pois))
      (state.poiSlice.pois[id] as NonCellPoiNode).details.discoveryState = snapshot.discoveryState;
    if (!attacker && pause) return 'groupDiscovered';
  }
  if (!attacker) return 'synced';
  enterRegionContactDraft(state, attacker);
  return 'leftMap';
}

/** При выходе из POI возвращаем игрока в сохранённую точку контакта на карте. */
function returnToRegionDraft(state: StoreState, durationMinutes = 0): void {
  // При выходе партия ещё находится внутри POI, даже если посещала вложенную комнату.
  const previous = outerPoi(
    state,
    state.poiSlice.pois[state.party.currentPartyPosition] as NonCellPoiNode,
  );
  const cellId = previous.rootCellId;
  movePartyDraft(state, cellId);
  advanceTimeDraft(state, durationMinutes, previous.id);
  prepareRegionDraft(state, cellId, previous.id);
  occupancyDraft.ensurePoiOccupancy(state, cellId);
  state.ui.currentScreen = 'regionMap';
}

export const worldDraft = {
  advanceTime: advanceTimeDraft,
  relocateToPoi: relocateToPoiDraft,
  enterRegion: enterRegionDraft,
  travelToPoi: travelToPoiDraft,
  commitRegion: commitRegionDraft,
  enterPoiFromRegion: enterPoiFromRegionDraft,
  returnToRegion: returnToRegionDraft,
};

export const createWorldSlice: GameSlice<WorldSlice> = (set, get) => ({
  currentTime: START_DATE,
  weather: 'clear',
  regions: {},

  actions: {
    // Сначала применяем шаг карты вместе с дневными событиями. Только после этого можно
    // решить, доступен ли вход в выбранный POI и кто из догнавших игрока может напасть.
    synchronizeRegion: (simulation, command) => {
      let result: RegionSyncResult = 'synced';
      set((state) => {
        commitRegionDraft(state, simulation);
        switch (command?.type) {
          case 'screen':
            openScreenDraft(state.ui, command.screen);
            result = 'leftMap';
            break;
          case 'intercept':
            result = interceptDraft(state, simulation, command);
            break;
          case 'enterRegion':
            result = crossRegionDraft(state, command);
            break;
          case 'enterPoi':
            if (enterPoiFromRegionDraft(state, command.poiId)) result = 'leftMap';
            break;
        }
      });
      return result;
    },
    startNewGame: () => {
      set((state) => {
        resetGameRng();
        bootstrapNewGame(state);
      });
    },

    endBattle: (combatResult) => {
      const mergedLogs: Record<string, EffectLog[]> = {};

      set((state) => {
        const traitEffects = traitsDraft.collectBattleEndEffects(state, combatResult.combatStatus);
        const charactersEffectLogs = TraitEffectManager.processTraitEffects(traitEffects, {
          state,
        });
        const characterGrowthLogs = characterDraft.processBattleEnd(state, combatResult);

        const allCharacterIds = new Set([
          ...Object.keys(charactersEffectLogs),
          ...Object.keys(characterGrowthLogs),
        ]);

        allCharacterIds.forEach((id) => {
          mergedLogs[id] = [
            ...(charactersEffectLogs[id] || []),
            ...(characterGrowthLogs[id] || []),
          ];
        });
      });

      return mergedLogs;
    },
    changeTime: (minutes) => set((state) => passTimeDraft(state, minutes, 'wait')),

    travelToPoi: (targetPoiId) => {
      set((state) => {
        if (state.interactionSlice.currentInteraction) {
          if (!getInteractionForPlayerChoice(state)) return;
          const { poiTransitions } = resolveInteractionNavigation(state);
          const route = poiTransitions.find((option) => option.poiId === targetPoiId);
          if (!route || route.isDisabled) return;
        }

        const travel = TravelManager.computeTravel(state, targetPoiId);
        if (!travel.canTravel) return;
        travelToPoiDraft(state, targetPoiId, travel);
      });
    },

    restForMinutes: (minutes) => set((state) => passTimeDraft(state, minutes, 'rest')),

    restUntilMorning: () => {
      const state = get();
      const diffMinutes =
        (nextSleepEnd(state.world.currentTime) - state.world.currentTime) / 60_000;

      get().world.actions.restForMinutes(diffMinutes);
    },
  },
});
