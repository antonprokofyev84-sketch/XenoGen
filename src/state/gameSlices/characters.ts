/**
 * Хранит персонажей и рассчитывает их характеристики для интерфейса, боёв и действий.
 * Доступ к текущим значениям идёт через characterSelectors. Системы, которые меняют
 * несколько частей мира одновременно, используют characterDraft в общей транзакции.
 */
import { PROTAGONIST_TEMPLATE } from '@/data/character.templates';
import type { StoreState } from '@/state/useGameState';
import {
  processBattleGrowth,
  updateBattleStatistics,
} from '@/systems/characters/combatGrowthSystem';
import { applyStaminaDelta } from '@/systems/characters/stamina';
import { SKILL_KEYS } from '@/types/character.types';
import type {
  BaseStats,
  Character,
  MainStatKey,
  MainStats,
  SecondaryStats,
  SkillKey,
  Skills,
} from '@/types/character.types';
import type { CombatResult } from '@/types/combat.types';
import type { EffectLog } from '@/types/logs.types';

import type { GameSlice } from '../types';
import { equipmentSelectors } from './equipment';
import { traitsSelectors } from './traits';

export interface CharactersSlice {
  byId: Record<string, Character>; // All characters are stored here, indexed by ID
  protagonistId: string; // The ID of the main character
  actions: {
    setName: (characterId: string, name: string) => void;
    changeMainStat: (characterId: string, stat: MainStatKey, delta: number) => void;
    setMainStat: (characterId: string, stat: MainStatKey, value: number) => void;
    changeSkill: (characterId: string, skill: SkillKey, delta: number) => void;
    setSkill: (characterId: string, skill: SkillKey, value: number) => void;
    finalizeCharacterCreation: (characterId: string) => void;
    resetHpToMax: (characterId: string) => void;
    changeStamina: (characterId: string, delta: number) => void;
    resetStaminaToMax: (characterId: string) => void;
    resetProtagonist: () => void;
    processBattleEnd: (combatResult: CombatResult) => Record<string, EffectLog[]>;
  };
}

// Применение модификаторов к базовым значениям.

const applyMods = <T extends Record<string, number>>(
  base: T,
  ...mods: Record<string, number>[]
): T => {
  const result = { ...base };
  for (const modSet of mods) {
    for (const key in modSet) {
      if (key in result) {
        result[key as keyof T] = ((result[key as keyof T] || 0) + modSet[key]) as T[keyof T];
      }
    }
  }
  return result;
};

// Производные характеристики до применения модификаторов.

export const calculateMaxHp = (mainStats: MainStats, baseStats: BaseStats): number => {
  return baseStats.baseHp + Math.floor(mainStats.con / 1.5) + Math.floor(mainStats.str / 5);
};

const calculateMaxStamina = (mainStats: MainStats, baseStats: BaseStats): number => {
  return baseStats.baseStamina + mainStats.con + Math.floor(mainStats.will / 2);
};

const calculateInitiative = (mainStats: MainStats, baseStats: BaseStats): number => {
  return baseStats.baseInitiative + Math.floor(mainStats.dex / 20) + Math.floor(mainStats.int / 50);
};

const calculateArmor = (mainStats: MainStats, baseStats: BaseStats): number => {
  return baseStats.baseArmor + Math.floor(mainStats.con / 30);
};

const calculateCritChance = (mainStats: MainStats, baseStats: BaseStats): number => {
  return baseStats.baseCritChance + Math.floor(mainStats.per / 20) + Math.floor(mainStats.int / 50);
};

const calculateMeleeAttackPower = (mainStats: MainStats, baseStats: BaseStats): number => {
  return baseStats.baseMeleeDamage + Math.floor(mainStats.str / 10);
};

const calculateEvasion = (mainStats: MainStats): number => {
  return Math.floor(mainStats.dex / 2) + Math.floor(mainStats.per / 10);
};

// Чтение характеристик персонажа из текущей игры.

export const characterSelectors = {
  /** Возвращает персонажа, если он уже создан в этой партии. */
  selectCharacterById:
    (characterId: string) =>
    (state: StoreState): Character | undefined =>
      state.characters.byId[characterId],

  /** Главный герой может входить в отряд под собственным ID. */
  selectProtagonist: (state: StoreState): Character => {
    return state.characters.byId[state.characters.protagonistId] as Character;
  },

  selectMainStats:
    (characterId: string) =>
    (state: StoreState): MainStats => {
      const character = state.characters.byId[characterId];
      return character ? character.mainStats : ({} as MainStats);
    },

  selectSkills:
    (characterId: string) =>
    (state: StoreState): Skills => {
      const character = state.characters.byId[characterId];
      return character ? character.skills : ({} as Skills);
    },

  /** Вычисляет вторичные характеристики по основным и базовым значениям. */
  selectSecondaryStats:
    (characterId: string) =>
    (state: StoreState): SecondaryStats => {
      const character = state.characters.byId[characterId];
      if (!character)
        return {
          maxHp: 0,
          maxStamina: 0,
          armor: 0,
          evasion: 0,
          meleeAttackPower: 0,
          critChance: 0,
          initiative: 0,
        };

      const { mainStats, baseStats } = character;
      return {
        maxHp: calculateMaxHp(mainStats, baseStats),
        maxStamina: calculateMaxStamina(mainStats, baseStats),
        armor: calculateArmor(mainStats, baseStats),
        evasion: calculateEvasion(mainStats),
        meleeAttackPower: calculateMeleeAttackPower(mainStats, baseStats),
        critChance: calculateCritChance(mainStats, baseStats),
        initiative: calculateInitiative(mainStats, baseStats),
      };
    },

  /** Стартовые навыки героя до прибавления очков, распределённых игроком. */
  selectBaseSkills:
    (characterId: string) =>
    (state: StoreState): Skills => {
      const character = state.characters.byId[characterId];
      if (!character) return {} as Skills;
      const { mainStats } = character;
      return {
        melee: Math.floor(mainStats.str / 5 + mainStats.dex / 10),
        range: Math.floor(mainStats.per / 5 + mainStats.dex / 10),
        crafting: Math.floor(
          mainStats.int / 10 + mainStats.str / 10 + mainStats.dex / 10 + mainStats.per / 15,
        ),
        science: Math.floor(mainStats.int / 5 + mainStats.per / 10),
        medicine: Math.floor(mainStats.int / 5 + mainStats.dex / 15 + mainStats.per / 15),
        charisma: Math.floor(mainStats.will / 5 + mainStats.int / 10),
        survival: Math.floor(mainStats.per / 5 + mainStats.con / 15 + mainStats.will / 15),
        scouting: Math.floor(mainStats.per / 5 + mainStats.int / 10),
        trade: Math.floor(mainStats.int / 10 + mainStats.bty / 10 + mainStats.will / 10),
      };
    },

  /** Основные характеристики с поправками от черт и экипировки. */
  selectEffectiveMainStats:
    (characterId: string) =>
    (state: StoreState): MainStats => {
      const character = state.characters.byId[characterId];
      if (!character) return {} as MainStats;

      const traitMods = traitsSelectors.selectMainStatMods(characterId)(state);
      const equipmentMods = equipmentSelectors.selectMainStatMods(characterId)(state);

      return applyMods(character.mainStats, traitMods, equipmentMods);
    },

  /** Значения навыков для проверок с учётом черт и экипировки. */
  selectEffectiveSkills:
    (characterId: string) =>
    (state: StoreState): Skills => {
      const character = state.characters.byId[characterId];
      if (!character) return {} as Skills;

      const traitMods = traitsSelectors.selectSkillMods(characterId)(state);
      const equipmentMods = equipmentSelectors.selectSkillMods(characterId)(state);

      return applyMods(character.skills, traitMods, equipmentMods);
    },

  selectEffectiveSecondaryStats:
    (characterId: string) =>
    (state: StoreState): SecondaryStats => {
      const character = state.characters.byId[characterId];
      if (!character) return {} as SecondaryStats;

      const baseSecondary = characterSelectors.selectSecondaryStats(characterId)(state);
      const traitMods = traitsSelectors.selectSecondaryStatMods(characterId)(state);
      const equipmentMods = equipmentSelectors.selectSecondaryStatMods(characterId)(state);

      return applyMods(baseSecondary, traitMods, equipmentMods);
    },
};

// Изменения персонажа внутри текущей транзакции.

const setNameDraft = (state: StoreState, characterId: string, name: string) => {
  const char = state.characters.byId[characterId];
  if (char) char.name = name;
};

const changeMainStatDraft = (
  state: StoreState,
  characterId: string,
  stat: MainStatKey,
  delta: number,
) => {
  const char = state.characters.byId[characterId];
  if (char) char.mainStats[stat] = Math.max(0, char.mainStats[stat] + delta);
  return { type: 'modifyMainStat', stat, delta } as const;
};

const setMainStatDraft = (
  state: StoreState,
  characterId: string,
  stat: MainStatKey,
  value: number,
) => {
  const char = state.characters.byId[characterId];
  if (char) char.mainStats[stat] = value;
};

const changeSkillDraft = (
  state: StoreState,
  characterId: string,
  skill: SkillKey,
  delta: number,
) => {
  const char = state.characters.byId[characterId];
  if (char) char.skills[skill] = Math.max(0, char.skills[skill] + delta);
  return { type: 'modifySkill', skill, delta } as const;
};

const setSkillDraft = (state: StoreState, characterId: string, skill: SkillKey, value: number) => {
  const char = state.characters.byId[characterId];
  if (char) char.skills[skill] = value;
};

const resetHpToMaxDraft = (state: StoreState, characterId: string) => {
  const char = state.characters.byId[characterId];
  if (char) {
    const { mainStats, baseStats } = char;
    char.hp = calculateMaxHp(mainStats, baseStats);
  }
};

/**
 * Ограничивает запас теми же правилами, что и отдых на карте. Отрицательный остаток
 * сохраняем, поскольку по нему партия определяет усталость.
 */
const changeStaminaDraft = (state: StoreState, characterId: string, delta: number) => {
  const char = state.characters.byId[characterId];
  if (char) {
    const maxStamina = calculateMaxStamina(char.mainStats, char.baseStats);
    char.stamina = applyStaminaDelta(char.stamina, delta, maxStamina);
  }
};

const resetStaminaToMaxDraft = (state: StoreState, characterId: string) => {
  const char = state.characters.byId[characterId];
  if (char) {
    const { mainStats, baseStats } = char;
    char.stamina = calculateMaxStamina(mainStats, baseStats);
  }
};

const resetProtagonistDraft = (state: StoreState) => {
  const protagonistId = state.characters.protagonistId;
  const template = PROTAGONIST_TEMPLATE;
  if (template) {
    state.characters.byId[protagonistId] = { ...template };
  }
};

const processBattleEndDraft = (
  state: StoreState,
  combatResult: CombatResult,
): Record<string, EffectLog[]> => {
  const { combatStatus, characterMetrics } = combatResult;
  const logs: Record<string, EffectLog[]> = {};

  for (const [characterId, metrics] of Object.entries(characterMetrics)) {
    const character = state.characters.byId[characterId];
    if (!character) continue;

    logs[characterId] ??= [];

    updateBattleStatistics(character, combatStatus, metrics);

    const growthLogs = processBattleGrowth(state, characterId, metrics);
    if (growthLogs.length) {
      logs[characterId].push(...growthLogs);
    }
  }

  return logs;
};

// Другие системы вызывают эти операции при изменении мира в одной транзакции.
export const characterDraft = {
  setName: setNameDraft,
  changeMainStat: changeMainStatDraft,
  setMainStat: setMainStatDraft,
  changeSkill: changeSkillDraft,
  setSkill: setSkillDraft,
  resetHpToMax: resetHpToMaxDraft,
  changeStamina: changeStaminaDraft,
  resetStaminaToMax: resetStaminaToMaxDraft,
  resetProtagonist: resetProtagonistDraft,
  processBattleEnd: processBattleEndDraft,
};

// Публичные команды для изменения персонажей.

export const createCharactersSlice: GameSlice<CharactersSlice> = (set, get) => ({
  protagonistId: 'protagonist',
  byId: {},

  actions: {
    setName: (characterId, name) =>
      set((state) => {
        setNameDraft(state, characterId, name);
      }),

    changeMainStat: (characterId, stat, delta) =>
      set((state) => {
        changeMainStatDraft(state, characterId, stat, delta);
      }),

    setMainStat: (characterId, stat, value) =>
      set((state) => {
        setMainStatDraft(state, characterId, stat, value);
      }),

    changeSkill: (characterId, skill, delta) =>
      set((state) => {
        changeSkillDraft(state, characterId, skill, delta);
      }),

    setSkill: (characterId, skill, value) =>
      set((state) => {
        setSkillDraft(state, characterId, skill, value);
      }),

    finalizeCharacterCreation: (characterId: string) => {
      // Прибавляем к выбранным навыкам базовые значения от характеристик героя.

      set((state) => {
        const char = state.characters.byId[characterId];
        const baseSkills = characterSelectors.selectBaseSkills(characterId)(state);
        for (const skill of SKILL_KEYS) char.skills[skill] += baseSkills[skill];
      });

      get().characters.actions.resetHpToMax(characterId);
      get().characters.actions.resetStaminaToMax(characterId);
      get().equipment.actions.resetCharacterEquipment(characterId);
    },

    resetProtagonist: () =>
      set((state) => {
        resetProtagonistDraft(state);
      }),

    resetHpToMax: (characterId) =>
      set((state) => {
        resetHpToMaxDraft(state, characterId);
      }),

    resetStaminaToMax: (characterId) =>
      set((state) => {
        resetStaminaToMaxDraft(state, characterId);
      }),

    changeStamina: (characterId: string, delta: number) => {
      set((state) => {
        changeStaminaDraft(state, characterId, delta);
      });
      console.log(get().characters.byId[characterId]);
    },

    processBattleEnd: (combatResult: CombatResult): Record<string, EffectLog[]> => {
      let logs: Record<string, EffectLog[]> = {};

      set((state) => {
        logs = processBattleEndDraft(state, combatResult);
      });

      return logs;
    },
  },
});
