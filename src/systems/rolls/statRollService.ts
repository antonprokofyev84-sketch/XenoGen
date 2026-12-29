/**
 * Разрешает проверку характеристики или навыка конкретного персонажа одним броском
 * d100 из общего генератора игры. Берёт эффективное значение с учётом модификаторов
 * и возвращает вместе с исходом все числа, нужные для объяснения результата.
 */
import { characterSelectors } from '@/state/gameSlices/characters';
import type { StoreState } from '@/state/useGameState';
import { randomInt } from '@/systems/rolls/rng';
import type { MainStatKey, SkillKey } from '@/types/character.types';

export interface StatRollParams {
  characterId: string;
  stat: SkillKey | MainStatKey;
  difficulty?: number; // сложность против которой кидаем
}

export interface StatRollResult {
  stat: SkillKey | MainStatKey;
  statValue: number;
  difficulty: number;
  totalChance: number;
  roll: number;
  success: boolean;
  /** Бросок минус порог успеха. Положительное число показывает, скольких очков не хватило. */
  difference: number;
}

export function rollStatCheck(state: StoreState, params: StatRollParams): StatRollResult {
  const { characterId, stat, difficulty = 0 } = params;

  const skills = characterSelectors.selectEffectiveSkills(characterId)(state);
  const mainStats = characterSelectors.selectEffectiveMainStats(characterId)(state);

  const statValue =
    (skills as Record<string, number>)[stat] ?? (mainStats as Record<string, number>)[stat] ?? 0;

  // При равенстве сложности и характеристики успешен даже бросок 100.
  // Каждый пункт превышения сложности уменьшает шанс на один процентный пункт.
  const totalChance = 100 - difficulty + statValue;

  const roll = randomInt(1, 100);

  return {
    stat,
    statValue,
    difficulty,
    totalChance,
    roll,
    success: roll <= totalChance,
    difference: roll - totalChance,
  };
}
