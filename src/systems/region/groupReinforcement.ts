/**
 * Распределяет ночное пополнение до того, как базы отправят новые отряды.
 * Для каждого поселения или логова резервируем минимальный гарнизон и бойцов
 * для существующих групп. Остаток доступен для spawnGroup.ts в тот же день.
 */
import { isBattleParticipant } from '@/systems/region/groupBattle';
import { randomInt } from '@/systems/rolls/rng';
import type { PoiId } from '@/types/ids.types';
import type { PoiTemplateMap } from '@/types/poiContent.types';
import type { PoiPopulation, RegionRuntime, RegionRuntimeMap } from '@/types/region.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';

export interface BaseReinforcement {
  source: NonCellPoiNode & { group?: never; population: PoiPopulation };
  maxGroups?: number;
  liveGroups: number;
  recipients: PoiPopulation[];
  available: number;
}

function isBase(poi: NonCellPoiNode): poi is BaseReinforcement['source'] {
  return poi.group === undefined && poi.population !== undefined;
}

/**
 * Каждому подходящему отряду базы полагается один боец. Если людей не хватает,
 * выбираем получателей случайно без повторений.
 */
function allocateFighters(base: BaseReinforcement): void {
  const { recipients, available } = base;
  if (available < recipients.length) {
    // Выбираем только нужную часть списка. Уже выбранные отряды исключены из жеребьёвки.
    for (let i = 0; i < available; i++) {
      const index = randomInt(i, recipients.length - 1);
      [recipients[i], recipients[index]] = [recipients[index], recipients[i]];
    }
    recipients.length = available;
  }
  base.available -= recipients.length;
}

function collectBases(pois: readonly NonCellPoiNode[], templates: PoiTemplateMap) {
  const bases = new Map<PoiId, BaseReinforcement>();
  for (const source of pois) {
    if (!isBase(source)) continue;
    // У населённого POI фабрика берёт начальный состав из population шаблона.
    const { minGarrison = 0, maxGroups } = templates[source.templateId].population!;
    bases.set(source.id, {
      source,
      maxGroups,
      liveGroups: 0,
      recipients: [],
      available: Math.max(0, source.population.headcount - minGarrison),
    });
  }

  return bases;
}

function canRecover({ headcount, maxHeadcount }: PoiPopulation, id: PoiId, region?: RegionRuntime) {
  return headcount < maxHeadcount && !isBattleParticipant(region?.activeBattles ?? [], id);
}

/**
 * Фиксирует потребности по состоянию на полночь. Отряд в бою занимает место в лимите
 * базы, но пополнения не получает. Собственный ночной прирост базы станет доступен
 * для распределения только в следующие сутки.
 */
export function planReinforcements(
  pois: readonly NonCellPoiNode[],
  templates: PoiTemplateMap,
  regions: RegionRuntimeMap,
) {
  const bases = collectBases(pois, templates);
  const recoveries: { population: PoiPopulation; amount: number }[] = [];
  for (const { id, templateId, rootCellId, group, population } of pois) {
    if (!population) continue;
    const eligible = canRecover(population, id, regions[rootCellId]);
    if (group?.shelterId !== undefined) {
      // Валидатор требует населённую базу, markPoiForRemoval снимает связь сразу при её удалении.
      const base = bases.get(group.shelterId)!;
      base.liveGroups++;
      if (eligible) base.recipients.push(population);
    }
    // Фабрика создаёт population экземпляра только для шаблона с этим блоком.
    const amount = templates[templateId].population!.nightlyRecovery;
    if (eligible && amount) recoveries.push({ population, amount });
  }

  for (const base of bases.values()) allocateFighters(base);
  return { bases, recoveries };
}

/**
 * Применяет запланированный прирост и перевод бойцов. Каждый боец, полученный
 * подчинённым отрядом, вычитается из численности базы.
 */
export function applyReinforcements({
  bases,
  recoveries,
}: ReturnType<typeof planReinforcements>): void {
  for (const { population, amount } of recoveries) population.headcount += amount;
  for (const { source, recipients } of bases.values()) {
    source.population.headcount -= recipients.length;
    for (const recipient of recipients) recipient.headcount++;
  }
}
