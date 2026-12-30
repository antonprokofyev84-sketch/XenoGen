import { ESCORT_RULES } from '@/data/region.rules';
import { hasElapsed } from '@/systems/region/groupObservation';
import { regionDistance } from '@/systems/region/movement';
import type {
  GroupAlert,
  GroupAwareness,
  GroupComposition,
  GroupManeuver,
  RegionActor,
  RegionGroupSimulation,
} from '@/types/groupReaction.types';
import type { RegionPoiSnapshot } from '@/types/region.types';

type Guard = Pick<RegionGroupSimulation, 'employerFactionId' | 'awareness'>;

/** Один радиус для прогноза, немедленного вступления и нападения игрока. */
export function withinSupportRadius(distance: number) {
  return distance <= ESCORT_RULES.supportRadius + 1e-9;
}

/** Наёмник прерывает бегство ради контракта, обычный сопровождающий продолжает бежать. */
export function canProtect({ awareness, employerFactionId }: Guard) {
  return employerFactionId !== undefined || awareness.maneuver.type !== 'flee';
}

export function isEscortDefense(maneuver: GroupManeuver) {
  return maneuver.type === 'assist' && maneuver.order.type === 'escort';
}

/** Участники боёв уже исключены из free. Собеседник игрока также занят. */
export function* freeEscorts(free: RegionPoiSnapshot['pois'], heldPoiId?: string) {
  for (const id of Object.keys(free)) {
    const poi = free[id];
    const group = poi.group;
    if (group?.longTermGoal.type === 'escort' && id !== heldPoiId)
      yield { id, poi, group, goal: group.longTermGoal, awareness: group.awareness };
  }
}

/** Фиксируем доступность охраны до одновременного выбора манёвров. */
export function availableGuards(free: RegionPoiSnapshot['pois'], heldPoiId?: string) {
  const guards = [];
  for (const { id, group, goal } of freeEscorts(free, heldPoiId)) {
    if (canProtect(group)) guards.push({ id, escortTargetId: goal.escortTargetId });
  }
  return guards.sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** После последнего залпа погоня может возобновиться до общей очистки памяти. */
function rememberedGuard(record: GroupAlert | undefined, time: number) {
  if (!record || hasElapsed(record.until, time)) return;
  return { ...record.lastKnownComposition, position: record.lastKnownPosition };
}

/** Новое наблюдение заменяет старое независимо от порядка ID. Скрытые изменения не читаем. */
export function knownSupport(
  guards: ReturnType<typeof availableGuards>,
  target: RegionActor,
  { observations }: GroupAwareness,
  time: number,
  seen: readonly RegionActor[] = [],
): GroupComposition[] {
  const support: GroupComposition[] = [];
  for (const { id, escortTargetId } of guards) {
    if (escortTargetId !== target.id) continue;
    const guard = seen.find((actor) => actor.id === id) ?? rememberedGuard(observations[id], time);
    if (guard && withinSupportRadius(regionDistance(guard.position, target.position)))
      support.push(guard);
  }
  return support;
}
