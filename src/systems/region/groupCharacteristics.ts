/**
 * Переводит архетип и уровни отряда в характеристики для движения, разведки и боя.
 * Сила одного бойца постоянна при потерях. Общую силу и скорость пересчитываем
 * из текущей численности, поэтому последствия залпа сразу заметны на карте.
 */
import { GROUP_ARCHETYPE_PROFILES } from '@/data/initial/groupArchetypes';
import { MIN_GROUP_WALK_SPEED, NPC_HEADCOUNT_SPEED_PENALTY } from '@/data/region.rules';
import type { GroupCharacteristics, GroupStatRange } from '@/types/groupArchetype.types';
import type { GroupComposition, RegionGroupSimulation } from '@/types/groupReaction.types';
import type { ResolvedRegionLevels } from '@/types/region.types';
import { REGION_LEVEL_MAX } from '@/types/region.types';

/** Первый участник идёт с базовой скоростью. Каждый следующий замедляет группу. */
export function headcountWalkSpeed(speed: number, headcount: number, penalty: number): number {
  return Math.max(MIN_GROUP_WALK_SPEED, speed - penalty * (headcount - 1));
}

export function groupComposition({ headcount, fighterPower }: GroupComposition): GroupComposition {
  return { headcount, fighterPower };
}

export function groupPower(group: GroupComposition): number {
  return group.headcount * group.fighterPower;
}

export function groupWalkSpeed(
  group: Pick<RegionGroupSimulation, 'headcount' | 'baseWalkSpeed'>,
): number {
  return headcountWalkSpeed(group.baseWalkSpeed, group.headcount, NPC_HEADCOUNT_SPEED_PENALTY);
}

/**
 * Для восприятия, разведки, скрытности и выносливости оба уровня имеют одинаковый вес.
 * Для силы бойца каждый уровень задаёт отдельный множитель. Например, при
 * threat = 9 и techLevel = 0 характеристики окажутся в середине диапазонов,
 * а сила бойца будет 4 × 1 = 4.
 */
export function resolveGroupCharacteristics(
  archetypeId: string,
  regionLevels: ResolvedRegionLevels,
): GroupCharacteristics {
  const archetype = GROUP_ARCHETYPE_PROFILES[archetypeId];
  const sum = regionLevels.threat + regionLevels.techLevel;
  // Доля пути от min до max. Сумма уровней меняется от 0 до 18, поэтому t лежит в [0, 1].
  const t = sum / (2 * REGION_LEVEL_MAX);
  // При умножении степеней складываются показатели.
  // Сила бойца = 4^(threat / 9) × 4^(techLevel / 9) = 4^(sum / 9).
  // Выделяем целую часть показателя, чтобы при разнице сумм в 9 уровней
  // сила отличалась ровно в 4 раза без погрешности округления.
  const multiplier = 4 ** Math.floor(sum / REGION_LEVEL_MAX);
  const fraction = 4 ** ((sum % REGION_LEVEL_MAX) / REGION_LEVEL_MAX);
  const interpolate = ({ min, max }: GroupStatRange) => min + (max - min) * t;
  return {
    fighterPower: multiplier * fraction,
    perception: Math.round(interpolate(archetype.perception)),
    scouting: Math.round(interpolate(archetype.scouting)),
    stealth: Math.round(interpolate(archetype.stealth)),
    maxStamina: interpolate(archetype.maxStamina),
    baseWalkSpeed: archetype.baseWalkSpeed,
  };
}
