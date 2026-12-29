/**
 * Обходит дерево мест внутри клетки и помечает целые ветви на удаление.
 * Здесь исчезнувшее место сразу перестаёт быть целью отрядов. Удаление самих
 * записей из стора выполняет sweepPendingRemovals в state/gameSlices/poi.ts.
 */
import { releaseGroupTarget } from '@/systems/region/groupGoal';
import { forgetBattleAlarm, forgetObservation } from '@/systems/region/groupManeuver';
import type { RemainingDays } from '@/types/common.types';
import type { PoiId } from '@/types/ids.types';
import type { NonCellPoiNode, WorldNodesById } from '@/types/worldNode.types';
import { isNonCellNode } from '@/types/worldNode.types';

/**
 * Уменьшает срок жизни места или блокировки входа при смене дня.
 *
 * ```text
 * null → не изменяется: состояние постоянно
 * 0    → остаётся 0
 * N>0  → уменьшается на 1
 * ```
 */
export function decreaseRemainingDays(days: RemainingDays): RemainingDays {
  if (days === null) {
    return null;
  }

  return Math.max(0, days - 1);
}

/** Непосредственные дети узла. */
export function getChildPoiIds(nodesById: WorldNodesById, nodeId: string): readonly PoiId[] {
  return nodesById[nodeId]?.childPoiIds ?? [];
}

/** Все потомки узла в порядке обхода в глубину, не включая сам узел. */
export function collectDescendantPoiIds(nodesById: WorldNodesById, nodeId: string): PoiId[] {
  const descendants: PoiId[] = [];
  const queue = [...getChildPoiIds(nodesById, nodeId)];

  while (queue.length > 0) {
    const currentId = queue.shift();
    if (currentId === undefined) {
      continue;
    }
    descendants.push(currentId);
    queue.push(...getChildPoiIds(nodesById, currentId));
  }
  return descendants;
}
/**
 * Рекурсивно помечает POI и всех его потомков на удаление.
 *
 * Пометка потомков обязательна именно на логическом этапе: иначе непомеченный
 * потомок успел бы выполнить собственный `onDayPass` до физического удаления.
 * Операция идемпотентна.
 */
export function markPoiForRemoval(nodesById: WorldNodesById, poiId: PoiId, time: number): void {
  const node = nodesById[poiId];
  if (!node || node.parentId === null) {
    return;
  }
  node.pendingRemoval = true;
  removeGroupReferences(nodesById, node, time);

  for (const childId of node.childPoiIds) {
    markPoiForRemoval(nodesById, childId, time);
  }
}

/**
 * Остальные отряды могут быть соседями удаляемого места в дереве. Например,
 * при разрушении базы её патруль остаётся на карте, но теряет источник пополнения.
 */
function removeGroupReferences(nodesById: WorldNodesById, node: NonCellPoiNode, time: number) {
  for (const id of getChildPoiIds(nodesById, node.rootCellId)) {
    const observer = nodesById[id];
    if (!isNonCellNode(observer) || !observer.group) continue;
    if (observer.group.shelterId === node.id) delete observer.group.shelterId;
    // У каждой размещённой мобильной группы есть позиция на карте региона.
    releaseGroupTarget(observer.group, node.id, observer.regionPosition!, node.rootCellId);
    if (node.group) {
      forgetBattleAlarm(observer.group.awareness, node.id, time);
      forgetObservation(observer.group.awareness, node.id, time);
    }
  }
}

/** Путь от узла до его корневой клетки, не включая сам узел. */
export function collectAncestorIds(nodesById: WorldNodesById, nodeId: string): string[] {
  const ancestors: string[] = [];
  let current = nodesById[nodeId];

  while (current && current.parentId !== null) {
    ancestors.push(current.parentId);
    current = nodesById[current.parentId];
  }
  return ancestors;
}
