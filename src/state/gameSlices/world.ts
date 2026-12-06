import { DEFAULT_EXPLORATION_DURATION, STAMINA_RECOVERY_PER_HOUR, START_DATE } from '@/constants';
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
import { resetGameRng } from '@/systems/rolls/rng';
import type { TravelResult } from '@/systems/travel/travelManager';
import { TravelManager } from '@/systems/travel/travelManager';
import { bootstrapNewGame } from '@/systems/world/newGameBootstrap';
import { resolveScoutExplorationLevel } from '@/systems/world/scouting';
import { advanceWorldTime } from '@/systems/world/timeProgression';
import type { CombatResult } from '@/types/combat.types';
import type { EffectLog } from '@/types/logs.types';
import type { ToD, Weather } from '@/types/world.types';
import { getNextTimeOfDayStart, resolveTimeOfDay } from '@/utils/timeOfDay';

import type { GameSlice } from '../types';
import { partySelectors } from '../useGameState';
import type { StoreState } from '../useGameState';
import { characterDraft } from './characters';
import { occupancyDraft } from './occupancy';
import { partyDraft } from './party';
import { getCurrentPoiDaysSinceLastVisit, poiDraft } from './poi';
import { traitsDraft } from './traits';

export interface WorldSlice {
  currentTime: number;
  weather: Weather;
  actions: {
    /** Собирает мир новой игры и запускает её одной транзакцией. */
    startNewGame: () => void;
    endBattle: (combatResult: CombatResult) => Record<string, EffectLog[]>;
    endDay: () => void;
    changeTime: (minutes: number) => void;
    scoutCell: (cellId: string, maxRollValue?: number, bonus?: number, duration?: number) => void;
    travelToPoi: (targetPoiId: string) => void;
    restUntilMorning: () => void;
    restForMinutes: (minutes: number) => void;
  };
}

// Селектор для вычисляемого времени суток
export const worldSelectors = {
  selectTimeOfDay: (state: StoreState): ToD => resolveTimeOfDay(state.world.currentTime),
};

function scoutCellDraft(
  state: StoreState,
  cellId: string,
  maxRollValue?: number,
  bonus = 0,
  duration = DEFAULT_EXPLORATION_DURATION,
) {
  const perception = partySelectors.selectHighestEffectiveMainStat('per')(state);
  const explorationLevel = resolveScoutExplorationLevel({
    maxRollValue: maxRollValue ?? perception,
    bonus,
  });

  poiDraft.exploreCell(state, cellId, explorationLevel, duration);
}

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
 * Advances world time on the draft, refreshing occupancy on timeslot/day change
 * and running one day tick per crossed day boundary. Fully atomic.
 */
function advanceTimeDraft(state: StoreState, minutes: number) {
  const { newTime, daysPassed, oldTimeSlotIndex, newTimeSlotIndex } = advanceWorldTime(
    state.world.currentTime,
    minutes,
  );

  state.world.currentTime = newTime;

  for (let i = 0; i < daysPassed; i++) {
    runDayTickDraft(state);
  }

  // Occupancy разрешается однократно и только для конечного time slot: промежуточные
  // раскладки игрок не видит, а дневные тики до этого момента могли удалить POI.
  if (oldTimeSlotIndex !== newTimeSlotIndex || daysPassed > 0) {
    occupancyDraft.refreshOccupancy(state);
  }
}

/** Завершает посещение и открывает выбранный узел на момент прибытия. */
function relocateToPoiDraft(state: StoreState, targetPoiId: string, durationMinutes = 0): void {
  const targetPoi = state.poiSlice.pois[targetPoiId];

  endInteraction(state);
  poiDraft.processCurrentPoiExit(state);

  // Позиция партии меняется до изменения времени: refreshOccupancy использует её как якорь.
  partyDraft.moveToPoi(state, targetPoiId);

  advanceTimeDraft(state, durationMinutes);

  const daysPassed = getCurrentPoiDaysSinceLastVisit(state);
  poiDraft.processPoiEnter();

  const isCellTarget = targetPoi.parentId === null;

  //TODO potentially we should scout any poi.
  if (isCellTarget && daysPassed > 0) {
    scoutCellDraft(state, targetPoiId);
  }

  occupancyDraft.ensurePoiOccupancy(state, targetPoiId);

  if (!isCellTarget) {
    startPoiInteraction(state);
  }

  state.ui.currentScreen = isCellTarget ? 'strategicMap' : 'poiView';
}

function travelToPoiDraft(
  state: StoreState,
  targetPoiId: string,
  travel: TravelResult,
  timeOverride?: number,
): void {
  partyDraft.changeStamina(state, -travel.staminaCost);
  relocateToPoiDraft(state, targetPoiId, timeOverride ?? travel.timeCost);
}

export const worldDraft = {
  advanceTime: advanceTimeDraft,
  relocateToPoi: relocateToPoiDraft,
  travelToPoi: travelToPoiDraft,
  runDayTick: runDayTickDraft,
};

export const createWorldSlice: GameSlice<WorldSlice> = (set, get) => ({
  currentTime: START_DATE,
  weather: 'clear',

  actions: {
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
    endDay: () => {
      set((state) => {
        if (state.interactionSlice.pendingTransition) return;
        runDayTickDraft(state);
        occupancyDraft.refreshOccupancy(state);
        finishInteractionStep(state);
      });
    },

    changeTime: (minutes: number) => {
      set((state) => {
        if (state.interactionSlice.pendingTransition) return;
        advanceTimeDraft(state, minutes);
        finishInteractionStep(state);
      });
    },

    scoutCell: (cellId, maxRollValue, bonus, duration) => {
      set((state) => {
        if (state.interactionSlice.pendingTransition) return;
        scoutCellDraft(state, cellId, maxRollValue, bonus, duration);
      });
    },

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

    restForMinutes: (minutes) => {
      set((state) => {
        if (state.interactionSlice.pendingTransition) return;
        advanceTimeDraft(state, minutes);
        const staminaRestored = Math.floor((minutes / 60) * STAMINA_RECOVERY_PER_HOUR);
        partyDraft.changeStamina(state, staminaRestored);
        finishInteractionStep(state);
      });
    },

    restUntilMorning: () => {
      const state = get();
      const nextMorning = getNextTimeOfDayStart(state.world.currentTime, 'morning');
      const diffMs = nextMorning - state.world.currentTime;
      const diffMinutes = Math.round(diffMs / 60000);

      // Вызываем наш новый, более универсальный экшен
      get().world.actions.restForMinutes(diffMinutes);
    },
  },
});
