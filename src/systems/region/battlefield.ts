/**
 * Решает, оставить ли на карте место битвы после последнего залпа. groupBattle.ts
 * сохраняет потери каждого выбывшего отряда, потому что к финальному залпу его
 * уже может не быть даже в основном сторе. Место создаётся через createRegionPlace.
 */
import { REGION_BATTLE_RULES } from '@/data/region.rules';
import { battleLosses, combatPoi } from '@/systems/region/battleParticipants';
import { createRegionPlace } from '@/systems/region/createRegionPlace';
import { rollChance } from '@/systems/rolls/rng';
import type { RegionBattle, RegionPoiSnapshot } from '@/types/region.types';

/**
 * Шанс появления одного места за весь бой. Вычитаем вероятность того, что ни одна
 * из смертей не привела к появлению места. Для проверки достаточно одного броска.
 */
export function battlefieldChance(deaths: number): number {
  return 1 - (1 - REGION_BATTLE_RULES.battlefieldChancePerCasualty) ** deaths;
}

/** Складывает потери выживших и уже выбывших групп, в том числе при взаимной гибели. */
export function rollBattlefield(snapshot: RegionPoiSnapshot, battle: RegionBattle): void {
  const survivors = battle.sides.flat().map((participant) => {
    const { group, regionLevelOverrides } = combatPoi(snapshot.pois, participant);
    return battleLosses(participant, group.headcount, regionLevelOverrides);
  });
  const groups = [...battle.departed, ...survivors];
  // При завершении залпом хотя бы одна сторона полностью погибла.
  const deaths = groups.reduce((sum, group) => sum + group.lost, 0);
  if (!rollChance(battlefieldChance(deaths))) return;

  // Богатство и техника зависят от того, чьи бойцы погибли. На опасность места
  // каждый участвовавший отряд влияет одинаково, даже если он не потерял людей.
  const weighted = (key: 'techLevel' | 'prosperity') =>
    Math.round(groups.reduce((sum, group) => sum + group[key] * group.lost, 0) / deaths);

  createRegionPlace(snapshot, {
    templateId: REGION_BATTLE_RULES.battlefieldTemplateId,
    position: battle.position,
    discoveryState: battle.discoveryState === 'hidden' ? 'hidden' : 'revealed',
    regionLevelOverrides: {
      techLevel: weighted('techLevel'),
      prosperity: weighted('prosperity'),
      threat: Math.round(groups.reduce((sum, { threat }) => sum + threat, 0) / groups.length),
    },
  });
}
