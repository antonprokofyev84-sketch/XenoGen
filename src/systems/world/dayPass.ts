/**
 * Проводит ночное пополнение и дневные события, уменьшает сроки жизни и блокировки входа.
 * В gameSlices/world.ts сначала доводят все запущенные регионы до полуночи,
 * затем через poiDraft вызывают этот расчёт. По истечении срока отряды
 * уходят к выходу. На карте без выходов их помечаем на удаление, как статичные POI.
 */
import { REGION_MAP_DEFINITIONS } from '@/data/initial/regions';
import type { RegionParameterChange } from '@/systems/effects/regionEffects';
import { applyRegionChange, prepareRegionChange } from '@/systems/effects/regionEffects';
import { leaveRegion } from '@/systems/region/groupGoal';
import { applyReinforcements, planReinforcements } from '@/systems/region/groupReinforcement';
import type { GroupSpawn } from '@/systems/region/spawnGroup';
import { applyGroupSpawn, prepareGroupSpawn } from '@/systems/region/spawnGroup';
import { rollChance } from '@/systems/rolls/rng';
import { resolvePoiRegionLevels } from '@/systems/world/regionLevels';
import { decreaseRemainingDays, markPoiForRemoval } from '@/systems/world/worldTree';
import type { PoiDayPassRule, PoiTemplateMap } from '@/types/poiContent.types';
import type { RegionRuntimeMap, ResolvedRegionLevels } from '@/types/region.types';
import type { CellNode, NonCellPoiNode, WorldNodesById } from '@/types/worldNode.types';
import { isNonCellNode } from '@/types/worldNode.types';
import { matchesComparison } from '@/utils/matchesComparison';

function passesDayRule(rule: PoiDayPassRule, levels: ResolvedRegionLevels): boolean {
  for (const condition of rule.conditions ?? []) {
    if (!matchesComparison(levels[condition.param], condition)) return false;
  }
  return rule.chance === undefined || rollChance(rule.chance);
}

/**
 * Условия читают состояние начала дня. Сначала резервируем бойцов для пополнения
 * отрядов, затем собираем приказы на отправку новых групп и изменения клетки.
 * Это позволяет проверять все правила до первого изменения параметров региона.
 */
function applyDailyEffects(
  initialPois: NonCellPoiNode[],
  nodesById: WorldNodesById,
  templates: PoiTemplateMap,
  regions: RegionRuntimeMap,
  time: number,
): void {
  const reinforcements = planReinforcements(initialPois, templates, regions);
  const changes: RegionParameterChange[] = [];
  const spawns: GroupSpawn[] = [];

  function prepareRule(rule: PoiDayPassRule, poi: NonCellPoiNode, cell: CellNode) {
    for (const effect of rule.effects) {
      switch (effect.type) {
        case 'changeRegionParameter': {
          const change = prepareRegionChange(cell, effect);
          if (change) changes.push(change);
          break;
        }
        case 'spawnGroup': {
          // Все непомеченные статичные базы с population уже учтены в расчёте.
          const base = reinforcements.bases.get(poi.id)!;
          const spawn = prepareGroupSpawn(base, effect, templates, nodesById);
          if (spawn) spawns.push(spawn);
          break;
        }
      }
    }
  }

  for (const poi of initialPois) {
    const template = templates[poi.templateId];
    if (!template?.onDayPass) continue;
    const cell = nodesById[poi.rootCellId] as CellNode;
    const levels = resolvePoiRegionLevels(cell, template, poi);
    for (const rule of template.onDayPass) {
      if (passesDayRule(rule, levels)) prepareRule(rule, poi, cell);
    }
  }

  // Все проверки завершены. Фабрика фиксирует уровни групп до изменения параметров клетки.
  for (const spawn of spawns) applyGroupSpawn(spawn, nodesById, regions, time);
  applyReinforcements(reinforcements);
  for (const change of changes) applyRegionChange(change);
}

function canLeaveRegion({ group, rootCellId }: NonCellPoiNode): boolean {
  return Boolean(group && REGION_MAP_DEFINITIONS[rootCellId]?.exits?.length);
}

/**
 * Проводит один день для мест, существовавших к полуночи. Сначала применяет
 * пополнение и дневные эффекты, затем уменьшает сроки блокировки и жизни. Поэтому место
 * с одним оставшимся днём ещё выполнит последнее действие, а новый патруль
 * впервые пройдёт эту проверку следующей ночью.
 */
export function runPoiDayPass(
  nodesById: WorldNodesById,
  templates: PoiTemplateMap,
  time: number,
  regions: RegionRuntimeMap,
): void {
  const initialPois = Object.values(nodesById).filter(isNonCellNode);
  const activePois = initialPois.filter((poi) => !poi.pendingRemoval);
  applyDailyEffects(activePois, nodesById, templates, regions, time);

  for (const poi of initialPois) {
    const { details } = poi;
    if (details.entryDisabledDaysLeft === 1) delete details.entryDisabledDaysLeft;
    else if (details.entryDisabledDaysLeft !== undefined) details.entryDisabledDaysLeft--;

    // К этому моменту мог истечь срок родителя, вместе с ним помечено всё поддерево.
    if (poi.pendingRemoval) continue;
    details.lifetimeDaysLeft = decreaseRemainingDays(details.lifetimeDaysLeft);
    if (poi.population?.headcount === 0) {
      markPoiForRemoval(nodesById, poi.id, time);
      continue;
    }
    if (details.lifetimeDaysLeft !== 0) continue;
    if (canLeaveRegion(poi)) leaveRegion(poi);
    else markPoiForRemoval(nodesById, poi.id, time);
  }
}
