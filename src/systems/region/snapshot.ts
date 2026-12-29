/**
 * Собирает из основного стора рабочую копию одной клетки для симуляции региона.
 * Фоновому расчёту нужны места, группы и бои (RegionPoiSnapshot). Открытая карта
 * дополняет их партией игрока, её маршрутом и лагерем (RegionSimulation).
 * Обратную запись выполняют world.ts в gameSlices и systems/world/regionSimulation.ts.
 */
import { current, isDraft } from 'immer';

import { REGION_MAP_DEFINITIONS } from '@/data/initial/regions';
import {
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
  PLAYER_BASE_SPEED,
  PLAYER_HEADCOUNT_SPEED_PENALTY,
} from '@/data/region.rules';
import { characterSelectors } from '@/state/gameSlices/characters';
import { partySelectors } from '@/state/gameSlices/party';
import type { StoreState } from '@/state/useGameState';
import { reviewAfterWithdrawals, withdrawBattleGroup } from '@/systems/region/groupBattle';
import { headcountWalkSpeed } from '@/systems/region/groupCharacteristics';
import { resolveGroupProfile } from '@/systems/region/groupProfile';
import { resolvePlayerRegionProfile } from '@/systems/region/playerProfile';
import { resolvePlayerScoutProfile } from '@/systems/region/playerScouting';
import { resolvePoiEntryBlock } from '@/systems/world/poiEntry';
import type {
  RegionBattle,
  RegionPoiSnapshot,
  RegionRuntime,
  RegionSimulation,
} from '@/types/region.types';
import type { CellNode, NonCellPoiNode } from '@/types/worldNode.types';

/** Снимок строится и внутри транзакции Immer. structuredClone не принимает прокси draft. */
function cloneSnapshotValue<T extends object>(value: T): T {
  return structuredClone(isDraft(value) ? current(value) : value);
}

/** Регион начинает жить при первом посещении или отправке отряда с базы. */
export function createRegionRuntime(time: number): RegionRuntime {
  return {
    nextDynamicPoiSequence: 1,
    activeBattles: [],
    lastSimulatedTime: time,
  };
}

/**
 * Берёт только прямых детей клетки. Например, на карте видна таверна, а её комнаты
 * остаются в дереве мира. Исключает помеченные на удаление отряды также из копии боёв.
 */
export function createRegionPois(
  state: StoreState,
  cellId: string,
  activeBattles: RegionRuntime['activeBattles'],
): RegionSimulation['pois'] {
  const cell = state.poiSlice.pois[cellId] as CellNode;
  const pois: RegionSimulation['pois'] = {};
  const changed = new Set<RegionBattle>();
  for (const id of cell.childPoiIds) {
    const poi = state.poiSlice.pois[id] as NonCellPoiNode;
    // Мировое событие могло завершить POI ещё до физического удаления.
    if (poi.pendingRemoval) {
      if (poi.group) {
        const battle = withdrawBattleGroup(
          activeBattles,
          id,
          poi.population.headcount,
          poi.regionLevelOverrides,
        );
        if (battle) changed.add(battle);
      }
      continue;
    }
    // У прямых детей клетки с картой позиция обязательна по initial-валидатору.
    const entry = {
      templateId: poi.templateId,
      position: { ...poi.regionPosition! },
      discoveryState: poi.details.discoveryState,
      discoveryDifficulty: poi.details.discoveryDifficulty,
      lifetimeDaysLeft: poi.details.lifetimeDaysLeft,
    };
    if (poi.group) {
      const { stamina, awareness, longTermGoal } = poi.group;
      pois[id] = {
        ...entry,
        regionLevelOverrides: { ...poi.regionLevelOverrides },
        group: {
          ...resolveGroupProfile(state, poi),
          stamina,
          longTermGoal: cloneSnapshotValue(longTermGoal),
          awareness: cloneSnapshotValue(awareness),
        },
      };
    } else {
      pois[id] = {
        ...entry,
        regionLevelOverrides: poi.regionLevelOverrides && { ...poi.regionLevelOverrides },
      };
    }
  }
  // Помеченный участник может идти в списке детей после спешащего к нему отряда.
  reviewAfterWithdrawals(pois, activeBattles, changed);
  return pois;
}

/** Копирует бои до обработки POI, чтобы исключение выбывших не изменило основной стор. */
export function createRegionPoiSnapshot(state: StoreState, cellId: string): RegionPoiSnapshot {
  // Снимок собирают при открытии или пересчёте уже созданного региона.
  const runtime = state.world.regions[cellId]!;
  // Для таких клеток карта определена при сборке мира.
  const definition = REGION_MAP_DEFINITIONS[cellId]!;
  const activeBattles = cloneSnapshotValue(runtime.activeBattles);
  const pois = createRegionPois(state, cellId, activeBattles);
  return {
    cellId,
    defeatedPoiIds: [],
    departedPoiIds: [],
    nextDynamicPoiSequence: runtime.nextDynamicPoiSequence,
    currentTime: state.world.currentTime,
    size: { ...definition.size },
    activeBattles,
    pois,
  };
}

/**
 * Готовит состояние для RegionController при входе на карту и после синхронизации.
 * Партия в этот момент находится в самой клетке, поэтому её позиция в мире даёт ID карты.
 */
export function createRegionSimulation(state: StoreState): RegionSimulation {
  const { currentPartyPosition: cellId, regionPosition, regionActivity, travelMode } = state.party;
  // Только активная карта проверяет доступность перехвата. В фоне игрока нет,
  // и даже закрытая группа может обыскать его последнюю известную позицию.
  const snapshot = createRegionPoiSnapshot(state, cellId);
  for (const [id, poi] of Object.entries(snapshot.pois)) {
    poi.entryBlock = resolvePoiEntryBlock(state, id);
  }
  const members = partySelectors.selectActivePartyMembers(state).map((member) => ({
    id: member.id,
    name: member.name,
    stamina: member.stamina,
    maxStamina: characterSelectors.selectSecondaryStats(member.id)(state).maxStamina,
  }));
  return {
    ...snapshot,
    travelMode,
    playerProfile: resolvePlayerRegionProfile(state),
    scout: resolvePlayerScoutProfile(state),
    partyBaseSpeed:
      headcountWalkSpeed(
        PLAYER_BASE_SPEED,
        state.party.activeIds.length + state.party.captives.length,
        PLAYER_HEADCOUNT_SPEED_PENALTY,
      ) * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
    partyPosition: { ...regionPosition },
    partyActivity: regionActivity && cloneSnapshotValue(regionActivity),
    members,
  };
}
