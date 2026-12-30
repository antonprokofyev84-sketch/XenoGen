/**
 * Настройки отрядов по архетипам. Шаблон POI выбирает запись по archetypeId.
 * Расчёт выполняет resolveGroupCharacteristics в systems/region/groupCharacteristics.ts.
 */
import type { GroupArchetypeMap } from '@/types/groupArchetype.types';

/**
 * perception задаёт дальность наблюдения, scouting — силу броска на обнаружение,
 * stealth — сложность обнаружения самого отряда по умолчанию,
 * maxStamina — максимальный запас выносливости.
 *
 * Для каждой характеристики min — значение при threat = 0 и techLevel = 0, max — при 9 и 9.
 * Каждый уровень опасности или техники самого отряда прибавляет 1/18 разницы между max и min.
 * Значение = min + (max − min) × (threat + techLevel) / 18.
 * Случайного броска нет. При min = max характеристика всегда одна и та же.
 *
 * Например, у wildDogs с threat = 1 и techLevel = 2 разведка равна
 * 45 + (75 − 45) × 3/18 = 50. Разведку и скрытность округляем до целого,
 * максимальную выносливость оставляем дробной.
 */
export const GROUP_ARCHETYPE_PROFILES: GroupArchetypeMap = {
  wildDogs: {
    priorityBias: { advantage: 1, prosperity: 1, hostility: 1 },
    perception: { min: 45, max: 75 },
    scouting: { min: 45, max: 75 },
    stealth: { min: 15, max: 35 },
    maxStamina: { min: 80, max: 120 },
    baseWalkSpeed: 32,
  },
  // Караван придаёт преимуществу в силе удвоенный вес. Если у фракции вес
  // богатства равен нулю, поправка архетипа оставляет его нулевым.
  caravan: {
    priorityBias: { advantage: 2, prosperity: 0.5, hostility: 1 },
    perception: { min: 30, max: 60 },
    scouting: { min: 30, max: 60 },
    stealth: { min: 10, max: 30 },
    maxStamina: { min: 80, max: 120 },
    baseWalkSpeed: 24,
  },
  patrol: {
    priorityBias: { advantage: 0.5, prosperity: 0.25, hostility: 3 },
    perception: { min: 45, max: 80 },
    scouting: { min: 45, max: 80 },
    stealth: { min: 20, max: 45 },
    maxStamina: { min: 100, max: 160 },
    baseWalkSpeed: 32,
  },
  fixtureAggressive: {
    priorityBias: { advantage: 1, prosperity: 1, hostility: 1 },
    perception: { min: 70, max: 70 },
    scouting: { min: 70, max: 70 },
    stealth: { min: 30, max: 30 },
    maxStamina: { min: 100, max: 100 },
    baseWalkSpeed: 32,
  },
  fixtureCowardly: {
    priorityBias: { advantage: 1, prosperity: 1, hostility: 1 },
    perception: { min: 70, max: 70 },
    scouting: { min: 70, max: 70 },
    stealth: { min: 15, max: 15 },
    maxStamina: { min: 100, max: 100 },
    baseWalkSpeed: 24,
  },
  fixtureStealth: {
    priorityBias: { advantage: 1, prosperity: 1, hostility: 1 },
    perception: { min: 0, max: 0 },
    scouting: { min: 0, max: 0 },
    stealth: { min: 100, max: 100 },
    maxStamina: { min: 80, max: 80 },
    baseWalkSpeed: 24,
  },
};
