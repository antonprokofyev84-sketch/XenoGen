import type { StoreState } from '@/state/useGameState';
import type { NpcId } from '@/types/ids.types';
import type { NpcDefinition, NpcDefinitionMap } from '@/types/npcContent.types';
import type { RuntimeNpc, RuntimeNpcMap } from '@/types/npcRuntime.types';
import { diffCalendarDays } from '@/utils/diffCalendarDays';

import type { GameSlice } from '../types';

/**
 * Изменяемое состояние NPC: отношения и история встреч.
 *
 * Неизменные данные личности сюда не копируются: они читаются из
 * `NPC_DEFINITIONS` по тому же ключу. Текущее место NPC принадлежит occupancy,
 * а характеристики и боевой билд — отдельным character/stat templates.
 */
export interface NpcSlice {
  byId: RuntimeNpcMap;

  actions: {
    /** Создаёт runtime-записи для всех авторских NPC. */
    initializeNpcs: (npcs: NpcDefinitionMap) => void;
    clearAllNpcs: () => void;
    setNpcAffection: (npcId: string, affection: number) => void;
  };
}

export const npcSelectors = {
  selectNpcById:
    (npcId: string) =>
    (state: StoreState): RuntimeNpc | undefined =>
      state.npcSlice.byId[npcId],
};

const createRuntimeNpc = (npcId: NpcId, definition: NpcDefinition): RuntimeNpc => ({
  id: npcId,
  affection: definition.affection ?? 0,
  timesMet: definition.timesMet ?? 0,
  lastDateMet: null,
});

const initializeNpcsDraft = (state: StoreState, npcs: NpcDefinitionMap) => {
  state.npcSlice.byId = Object.fromEntries(
    Object.entries(npcs).map(([npcId, npc]) => [npcId, createRuntimeNpc(npcId, npc)]),
  );
};

const clearAllNpcsDraft = (state: StoreState) => {
  state.npcSlice.byId = {};
};

const setNpcAffectionDraft = (state: StoreState, npcId: string, affection: number) => {
  const npc = state.npcSlice.byId[npcId];
  if (!npc) return;

  npc.affection = affection;
};

/**
 * Встречей считается выход из взаимодействия с NPC в недочерний контекст, а
 * не простое присутствие NPC в occupancy. Повторные взаимодействия в тот же
 * календарный день обновляют только `lastDateMet`, поэтому отдельная дневная
 * map не нужна.
 */
const registerCurrentNpcMeetingDraft = (state: StoreState) => {
  // Runtime вызывает helper только при завершении существующего NPC-разговора.
  const npcId = state.interactionSlice.currentInteraction!.npcId!;
  const npc = state.npcSlice.byId[npcId];

  const { currentTime } = state.world;

  if (npc.lastDateMet === null || diffCalendarDays(npc.lastDateMet, currentTime) > 0) {
    npc.timesMet += 1;
  }

  npc.lastDateMet = currentTime;
};

export const npcDraft = {
  initializeNpcs: initializeNpcsDraft,
  clearAllNpcs: clearAllNpcsDraft,
  setNpcAffection: setNpcAffectionDraft,
  registerCurrentNpcMeeting: registerCurrentNpcMeetingDraft,
};

export const createNpcSlice: GameSlice<NpcSlice> = (set) => ({
  byId: {},

  actions: {
    initializeNpcs: (npcs) =>
      set((state) => {
        initializeNpcsDraft(state, npcs);
      }),

    clearAllNpcs: () =>
      set((state) => {
        clearAllNpcsDraft(state);
      }),

    setNpcAffection: (npcId, affection) =>
      set((state) => {
        setNpcAffectionDraft(state, npcId, affection);
      }),
  },
});
