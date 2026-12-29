/**
 * Из настроек фракции отряд получает правила реакции и веса при выборе цели.
 * При старте новой игры initialReputation копируется в стор. Отношения NPC
 * друг к другу заданы отдельно в factionRelations.ts.
 */
import type { FactionDefinition, FactionDefinitionMap } from '@/types/factions.types';
import type { ReactionWindow } from '@/types/groupReaction.types';

/** У двух фракций наёмников различается только готовность напасть первыми. */
function mercenaryFaction(attack: ReactionWindow): FactionDefinition {
  return {
    isMercenary: true,
    groupReactionRules: {
      attack,
      avoid: { max: 95, to: 0, slope: 1.5 },
      help: { max: 85, from: 50, to: 50, slope: 2, minDelta: 25 },
    },
    initialReputation: -10,
    targetMotivation: { advantage: 1, prosperity: 1, hostility: 2 },
  };
}

export const FACTION_DEFINITIONS: FactionDefinitionMap = {
  scavengers: {
    groupReactionRules: {
      attack: { max: 50, from: 90 },
      avoid: { max: 70, to: 0 },
      help: { max: 5, from: 40, to: 60 },
    },
    initialReputation: -10,
    targetMotivation: { advantage: 2, prosperity: 3, hostility: 1 },
  },
  traders: {
    groupReactionRules: {
      attack: { max: 10, from: 85 },
      avoid: { max: 60, to: 50 },
      help: { max: 10, from: 55, to: 60, minDelta: 25 },
    },
    initialReputation: 0,
    targetMotivation: { advantage: 3, prosperity: 0, hostility: 1 },
  },
  mercenarys: mercenaryFaction({ max: 75, from: 70, slope: 1.5 }),
  mercenaryGuards: mercenaryFaction({ max: 10, from: 85 }),
  raiders: {
    initialReputation: -50,
    groupReactionRules: {
      attack: { max: 90, from: 60, slope: 1.5 },
      avoid: { max: 100, to: 0, slope: 2 },
      help: { max: 15, from: 30, to: 50, minDelta: 25 },
    },
    targetMotivation: { advantage: 1, prosperity: 1, hostility: 1 },
  },
  beasts: {
    initialReputation: -80,
    groupReactionRules: {
      attack: { max: 100, from: 100 },
      avoid: { max: 100, to: 0 },
    },
    targetMotivation: { advantage: 1, prosperity: 0, hostility: 1 },
  },
  player: {
    initialReputation: 1000,
    targetMotivation: { advantage: 1, prosperity: 0, hostility: 1 },
  },
  // Для этих NPC отношение к игроку зависит только от личной симпатии.
  independents: {
    initialReputation: 0,
    groupReactionRules: {
      help: { max: 50, from: 50, to: 50 },
    },
    targetMotivation: { advantage: 3, prosperity: 0, hostility: 1 },
  },
  // Фракции для проверки разных начальных отношений к игроку.
  testAlly: {
    initialReputation: 80,
    targetMotivation: { advantage: 1, prosperity: 1, hostility: 1 },
  },
  testNeutral: {
    initialReputation: 0,
    targetMotivation: { advantage: 1, prosperity: 1, hostility: 1 },
  },
  testEnemy: {
    initialReputation: -80,
    targetMotivation: { advantage: 1, prosperity: 1, hostility: 1 },
  },
};
