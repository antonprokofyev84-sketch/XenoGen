/**
 * Отправляет отряд с базы по дневному правилу spawnGroup. В dayPass.ts сначала
 * проверяются возможности всех баз, затем создаются выбранные отряды. Это даёт
 * каждой базе принять решение по одной и той же картине мира на начало дня.
 */
import { nextRegionPoiId } from '@/systems/region/createRegionPlace';
import { patrolAnchorId } from '@/systems/region/groupPatrol';
import type { BaseReinforcement } from '@/systems/region/groupReinforcement';
import { createRegionRuntime } from '@/systems/region/snapshot';
import { randomInt } from '@/systems/rolls/rng';
import { createPoiNode, groupPlacementAtBase, linkPoi } from '@/systems/world/initialWorldFactory';
import type { SpawnGroupEffect } from '@/types/gameEffect.types';
import type { GroupTemplateDefinition, PoiTemplateMap } from '@/types/poiContent.types';
import type {
  PoiMovementDefinition,
  RegionMovementTarget,
  RegionRuntimeMap,
} from '@/types/region.types';
import type { CellNode, NonCellPoiNode, WorldNodesById } from '@/types/worldNode.types';

export interface GroupSpawn {
  source: BaseReinforcement['source'];
  template: GroupTemplateDefinition;
  templateId: string;
  headcount: number;
}

/** Явная цель могла уйти с карты или исчезнуть до очередной отправки. */
function hasMovementTargets(movement: PoiMovementDefinition, nodes: WorldNodesById) {
  function present(id: string) {
    const target = nodes[id] as NonCellPoiNode | undefined;
    return target && !target.pendingRemoval;
  }
  function reachable(target: RegionMovementTarget) {
    return target.type === 'point' || present(target.poiId);
  }
  switch (movement.behavior) {
    case 'tradeRoute':
      return movement.stopCandidates.every(present);
    case 'route':
      return (
        (!movement.finish || reachable(movement.finish)) &&
        movement.stops.every((stop) => reachable(stop.target))
      );
    default: {
      const targetId = patrolAnchorId(movement);
      return targetId === undefined || present(targetId);
    }
  }
}

/**
 * Проверяет лимит отрядов и остаток людей после ночного пополнения. Если нужная
 * точка патруля или остановка уже исчезла, не расходуем бойцов на этот выход.
 */
export function prepareGroupSpawn(
  base: BaseReinforcement,
  { templateId, headcount: { min, max } }: SpawnGroupEffect,
  templates: PoiTemplateMap,
  nodes: WorldNodesById,
): GroupSpawn | undefined {
  // У отправляющей базы валидатор требует maxGroups и мобильный шаблон.
  if (base.liveGroups >= base.maxGroups! || base.available < min) return;
  const template = templates[templateId] as GroupTemplateDefinition;
  if (!hasMovementTargets(template.movement, nodes)) return;
  const headcount = randomInt(min, Math.min(max, base.available));
  return { source: base.source, template, templateId, headcount };
}

/**
 * Создаёт отряд у базы, добавляет его к дочерним POI клетки и вычитает отправленных
 * бойцов из гарнизона. Для ID использует общий счётчик мест и отрядов этого региона.
 */
export function applyGroupSpawn(
  { source, template, templateId, headcount }: GroupSpawn,
  nodes: WorldNodesById,
  regions: RegionRuntimeMap,
  time: number,
): void {
  const cell = nodes[source.rootCellId] as CellNode;
  // База размещена на карте. Первая отправка запускает ещё не посещённый регион с этой полуночи.
  const region = (regions[cell.id] ??= createRegionRuntime(time));
  const id = nextRegionPoiId(cell.id, region);
  const placement = groupPlacementAtBase(source, id, templateId);
  const group = createPoiNode(placement, cell, template, headcount);
  nodes[id] = group;
  linkPoi(nodes, group);
  source.population.headcount -= headcount;
}
