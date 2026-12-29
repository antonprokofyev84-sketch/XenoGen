/**
 * Хранит репутацию игрока у каждой фракции в текущей игре. newGameBootstrap.ts
 * заполняет её начальными значениями, затем игровые события меняют только этот
 * словарь. Встречи двух NPC используют отдельную таблицу factionRelations.ts.
 */
import { ALLY_THRESHOLD, ENEMY_THRESHOLD } from '@/data/factions.rules';
import type { StoreState } from '@/state/useGameState';
import type { FactionRelation, FactionStatus } from '@/types/factions.types';

import type { GameSlice } from '../types';

const REP_MIN = -100;
const REP_MAX = 100;
const PLAYER_REPUTATION = 1000;

/**
 * Переводит числовую репутацию в статус для интерфейса. Шансы реакции отряда
 * зависят от самого числа и могут отличаться при одинаковом статусе.
 */
export const resolveFactionStatus = (factionId: string, reputation: number): FactionStatus => {
  if (factionId === 'player') return 'player';
  if (reputation >= ALLY_THRESHOLD) return 'ally';
  if (reputation <= ENEMY_THRESHOLD) return 'enemy';
  return 'neutral';
};

export interface FactionsSlice {
  reputationById: Record<string, number>;
  actions: {
    initializeFactions: (reputationById: Record<string, number>) => void;
    changeReputation: (factionId: string, delta: number) => void;
  };
}

// Обновление репутации внутри общей транзакции мира.

const changeReputationDraft = (state: StoreState, factionId: string, delta: number) => {
  if (factionId === 'player') return null; // no-op
  const cur = state.factions.reputationById[factionId] ?? 0;
  const next = Math.max(REP_MIN, Math.min(REP_MAX, cur + delta));
  state.factions.reputationById[factionId] = next;
  return { type: 'modifyReputation', factionId, delta } as const;
};

const initializeFactionsDraft = (
  state: StoreState,
  reputationById: Record<string, number>,
): void => {
  state.factions.reputationById = reputationById;
};

export const factionsDraft = {
  initializeFactions: initializeFactionsDraft,
  changeReputation: changeReputationDraft,
};

export const factionsSelectors = {
  selectFactionRelation:
    (factionId: string) =>
    (state: StoreState): FactionRelation => {
      const reputation = state.factions.reputationById[factionId] ?? 0;
      return {
        reputation,
        status: resolveFactionStatus(factionId, reputation),
      };
    },
  selectStatus:
    (factionId: string) =>
    (state: StoreState): FactionStatus => {
      const reputation = state.factions.reputationById[factionId] ?? 0;
      return resolveFactionStatus(factionId, reputation);
    },
};

export const createFactionsSlice: GameSlice<FactionsSlice> = (set) => ({
  reputationById: {
    player: PLAYER_REPUTATION,
    scavengers: 0,
    mutants: -50,
  },
  actions: {
    initializeFactions: (reputationById: Record<string, number>) =>
      set((state) => {
        initializeFactionsDraft(state, reputationById);
      }),
    changeReputation: (factionId, delta) =>
      set((state) => {
        changeReputationDraft(state, factionId, delta);
      }),
  },
});
