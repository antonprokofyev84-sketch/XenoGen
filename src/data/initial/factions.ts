/**
 * Начальные настройки фракций. Отсюда groupProfile.ts берёт профиль реакции,
 * веса при выборе цели и готовность вступить в чужой бой. При старте новой игры
 * initialReputation копируется в стор. Отношения NPC друг к другу заданы отдельно
 * в factionRelations.ts.
 */
import type { FactionDefinitionMap } from '@/types/factions.types';

export const FACTION_DEFINITIONS: FactionDefinitionMap = {
  scavengers: {
    // На карте эту фракцию представляет тестовый отряд, который всегда убегает.
    assistance: 25,
    reactionProfileId: 'fixtureCowardly',
    initialReputation: -10,
    targetMotivation: { advantage: 2, prosperity: 3, hostility: 1 },
  },
  traders: {
    // Торговцы не вступают добровольно в чужие бои. Их собственную охрану
    // при нападении вызывает правило сопровождения из groupEscort.ts.
    assistance: 0,
    reactionProfileId: 'traders',
    initialReputation: 0,
    targetMotivation: { advantage: 3, prosperity: 0, hostility: 1 },
  },
  mercenarys: {
    assistance: 75,
    reactionProfileId: 'mercenaries',
    initialReputation: -10,
    targetMotivation: { advantage: 1, prosperity: 1, hostility: 2 },
  },
  raiders: {
    assistance: 50,
    initialReputation: -50,
    reactionProfileId: 'raiders',
    targetMotivation: { advantage: 1, prosperity: 1, hostility: 1 },
  },
  beasts: {
    assistance: 0,
    initialReputation: -80,
    reactionProfileId: 'wildDogs',
    targetMotivation: { advantage: 1, prosperity: 0, hostility: 1 },
  },
  player: {
    assistance: 0,
    initialReputation: 1000,
    targetMotivation: { advantage: 1, prosperity: 0, hostility: 1 },
  },
  // Для этих NPC отношение к игроку зависит только от личной симпатии.
  independents: {
    assistance: 50,
    initialReputation: 0,
    reactionProfileId: 'peaceful',
    targetMotivation: { advantage: 3, prosperity: 0, hostility: 1 },
  },
  // Фракции для проверки разных начальных отношений к игроку.
  testAlly: {
    assistance: 100,
    initialReputation: 80,
    targetMotivation: { advantage: 1, prosperity: 1, hostility: 1 },
  },
  testNeutral: {
    assistance: 50,
    initialReputation: 0,
    targetMotivation: { advantage: 1, prosperity: 1, hostility: 1 },
  },
  testEnemy: {
    assistance: 0,
    initialReputation: -80,
    targetMotivation: { advantage: 1, prosperity: 1, hostility: 1 },
  },
};
