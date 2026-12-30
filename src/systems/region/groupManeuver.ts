/**
 * Выбирает текущее действие отряда по тому, кого он заметил и что ещё помнит.
 * У отряда много записей в observations, но один активный maneuver. Погоня или
 * бегство временно прерывают основное занятие longTermGoal, например рейс каравана.
 * Само перемещение к выбранной точке выполняет groupMovement.ts.
 */
import {
  ESCORT_RULES,
  GROUP_THREAT_GRACE_MINUTES,
  GROUP_WITHDRAW_MINUTES,
  PRIORITY_SWITCH_MARGIN,
} from '@/data/region.rules';
import { battleKey } from '@/systems/region/battleParticipants';
import { hasElapsed } from '@/systems/region/groupObservation';
import { isAvoided } from '@/systems/region/groupReaction';
import { routeDestination } from '@/systems/region/groupRoute';
import { isEscortDefense } from '@/systems/region/groupSupport';
import { regionDistance } from '@/systems/region/movement';
import type {
  GroupAlert,
  GroupAwareness,
  GroupManeuver,
  RegionGroupSimulation,
} from '@/types/groupReaction.types';
import type { RegionBattle, RegionPoiSnapshot, RegionPoint } from '@/types/region.types';
import type { WorldNodesById } from '@/types/worldNode.types';

type ManeuverMap = {
  activeBattles: readonly RegionBattle[];
  pois: RegionPoiSnapshot['pois'] | WorldNodesById;
  /** Для автоматического выбора цели охраны действует радиус вокруг каравана. */
  escortCenter?: RegionPoint;
};

type ManeuverGroup = Pick<
  RegionGroupSimulation,
  'awareness' | 'longTermGoal' | 'employerFactionId'
>;

/** Обход принадлежит текущему манёвру. Патруль и рейс при отвлечении сохраняют цель. */
export function setGroupManeuver(
  { awareness, longTermGoal }: ManeuverGroup,
  maneuver: GroupManeuver,
): void {
  if (awareness.maneuver === maneuver) return;
  delete awareness.detour;
  awareness.maneuver = maneuver;
  if (longTermGoal.type === 'wander' && maneuver.type !== 'ordinary') delete longTermGoal.waypoint;
}

/** Сигнал охраны задаёт краткую угрозу независимо от личной встречи с нападающим. */
export function fleeBattle(
  group: RegionGroupSimulation,
  enemyId: string,
  position: RegionPoint,
  time: number,
): void {
  const { awareness } = group;
  awareness.battleAlarms ??= {};
  awareness.battleAlarms[enemyId] = {
    position: { ...position },
    until: Math.round(time) + GROUP_THREAT_GRACE_MINUTES * 60_000,
  };
  setGroupManeuver(group, { type: 'flee', task: 'evade' });
}

/** Конечная цель манёвра до выбора промежуточного поворота обхода. */
export function maneuverDestination(
  { awareness: { maneuver, observations }, longTermGoal }: ManeuverGroup,
  position: RegionPoint,
  { activeBattles, pois }: ManeuverMap,
): RegionPoint | undefined {
  switch (maneuver.type) {
    case 'pursue':
      return maneuver.task === 'moveToLastKnown'
        ? observations[maneuver.targetId].lastKnownPosition
        : maneuver.waypoint;
    case 'ordinary':
      if (longTermGoal.type === 'route') return routeDestination(longTermGoal, position, pois);
      if (longTermGoal.type !== 'stationary') return longTermGoal.waypoint;
      return;
    case 'assist':
      // Завершение, отмена и сборка снимка снимают приказы к исчезнувшим боям.
      return activeBattles.find((battle) => battleKey(battle) === maneuver.battleId)!.position;
    case 'waitForBattle':
    case 'flee':
      return maneuver.waypoint;
  }
}

/**
 * Группа может долго помнить врага, но убегает лишь от недавно замеченной угрозы.
 * Договорённость о передышке исключает цель из списка угроз.
 */
export function threatUntil(record: GroupAlert): number {
  if (!record.threat || record.ignoreUntil !== undefined) return -Infinity;
  if (record.threat !== 'scripted') return record.until;
  return Math.min(record.until, record.lastSeenAt + GROUP_THREAT_GRACE_MINUTES * 60_000);
}

export function threatPositions({ observations, battleAlarms }: GroupAwareness, time: number) {
  const positions: Record<string, RegionPoint> = {};
  for (const [id, record] of Object.entries(observations)) {
    if (!hasElapsed(threatUntil(record), time)) positions[id] = record.lastKnownPosition;
  }
  // Пока идёт тревога, уходим от центра боя, даже если запомнили врага в другом месте.
  for (const [id, alarm] of Object.entries(battleAlarms ?? {})) {
    if (!hasElapsed(alarm.until, time)) positions[id] = alarm.position;
  }
  return Object.keys(positions)
    .sort()
    .map((id) => positions[id]);
}

export function forgetBattleAlarm(awareness: GroupAwareness, id: string, time: number) {
  const alarms = awareness.battleAlarms;
  if (!alarms?.[id]) return;
  const { until } = alarms[id];
  delete alarms[id];
  if (!Object.keys(alarms).length) delete awareness.battleAlarms;
  updateEscapeRoute(awareness, Math.min(time, until));
}

/** Уход последней угрозы позволяет только закончить уже выбранный участок. */
export function updateEscapeRoute(awareness: GroupAwareness, time: number) {
  const { maneuver } = awareness;
  if (maneuver.type !== 'flee' || maneuver.task !== 'evade') return;
  if (threatPositions(awareness, time).length) {
    delete maneuver.waypoint;
  } else if (maneuver.waypoint) {
    awareness.maneuver = {
      ...maneuver,
      task: 'withdraw',
      waypoint: maneuver.waypoint,
      until: Math.round(time) + GROUP_WITHDRAW_MINUTES * 60_000,
    };
  } else resetGroupManeuver(awareness);
}

/** Прекращение замеченной погони не требует дополнительного участка withdraw. */
export function finishChase(awareness: GroupAwareness, time: number) {
  const { maneuver } = awareness;
  if (maneuver.type !== 'flee') return;
  if (threatPositions(awareness, time).length) delete maneuver.waypoint;
  else resetGroupManeuver(awareness);
}

export function startEvasion(
  group: ManeuverGroup,
  position: RegionPoint,
  map: ManeuverMap,
): GroupManeuver {
  const { maneuver } = group.awareness;
  // И при наблюдении угрозы, и при ответе на погоню наёмник продолжает защиту.
  if (group.employerFactionId !== undefined && isEscortDefense(maneuver)) return maneuver;
  if (maneuver.type === 'flee') {
    if (maneuver.task === 'evade') return maneuver;
    const { direction, followingEdge } = maneuver;
    return { type: 'flee', task: 'evade', direction, followingEdge };
  }
  const flee: GroupManeuver = { type: 'flee', task: 'evade' };
  const destination = maneuverDestination(group, position, map);
  if (destination) {
    const distance = regionDistance(position, destination);
    if (distance > 1e-9)
      flee.direction = {
        x: (destination.x - position.x) / distance,
        y: (destination.y - position.y) / distance,
      };
  }
  return flee;
}

/** Радиус ограничивает новый выбор, но не повторное обнаружение текущей цели. */
function isPursuitTarget(observation: GroupAlert, escortCenter?: RegionPoint): boolean {
  if (observation.action !== 'attack' || observation.ignoreUntil !== undefined) return false;
  return (
    !escortCenter ||
    regionDistance(observation.lastKnownPosition, escortCenter) <= ESCORT_RULES.alertRadius
  );
}

/** При равном приоритете выбирается ближайшая цель, затем меньший ID. */
function bestPursuitTarget(
  observations: GroupAwareness['observations'],
  seen: readonly string[],
  position: RegionPoint,
  escortCenter?: RegionPoint,
) {
  let best: string | undefined;
  for (const id of seen) {
    const candidate = observations[id];
    if (!isPursuitTarget(candidate, escortCenter)) continue;
    if (best === undefined || candidate.priorityScore > observations[best].priorityScore) {
      best = id;
      continue;
    }
    const current = observations[best];
    if (candidate.priorityScore < current.priorityScore) continue;
    const distance = regionDistance(position, candidate.lastKnownPosition);
    const other = regionDistance(position, current.lastKnownPosition);
    if (distance < other || (distance === other && id < best)) best = id;
  }
  return best;
}

/**
 * Оставляет прежнюю цель, пока новая не превосходит её на PRIORITY_SWITCH_MARGIN.
 * Иначе два близких по оценке противника заставляли бы отряд разворачиваться при каждой проверке.
 */
function choosePursuitTarget(
  { maneuver, observations }: GroupAwareness,
  best: string | undefined,
  seen: readonly string[],
): GroupManeuver {
  if (maneuver.type === 'pursue' && isPursuitTarget(observations[maneuver.targetId])) {
    const current = observations[maneuver.targetId];
    const canSwitch =
      best !== undefined &&
      observations[best].priorityScore >= current.priorityScore + PRIORITY_SWITCH_MARGIN;
    if (!canSwitch) {
      if (maneuver.task !== 'searchArea' || !seen.includes(maneuver.targetId)) return maneuver;
      best = maneuver.targetId;
    }
  }
  if (best !== undefined) return { type: 'pursue', task: 'moveToLastKnown', targetId: best };
  return maneuver.type === 'ordinary' ? maneuver : { type: 'ordinary' };
}

/**
 * Только защита по найму важнее выбранного бегства. Помощь и ожидание сохраняются
 * при появлении новой цели для атаки.
 */
export function chooseGroupManeuver(
  group: ManeuverGroup,
  position: RegionPoint,
  seen: readonly string[],
  map: ManeuverMap,
): GroupManeuver {
  const { awareness } = group;
  const { maneuver, observations } = awareness;
  if (seen.some((id) => observations[id].threat && observations[id].ignoreUntil === undefined)) {
    return startEvasion(group, position, map);
  }
  if (maneuver.type === 'flee' || maneuver.type === 'assist' || maneuver.type === 'waitForBattle')
    return maneuver;
  const best = bestPursuitTarget(observations, seen, position, map.escortCenter);
  return choosePursuitTarget(awareness, best, seen);
}

/** Пересчёт нужен, если цель начала или перестала влиять на курс либо сдвинулась. */
function influenceChanged(
  before: GroupAlert | undefined,
  after: GroupAlert,
  active: (record: GroupAlert) => boolean,
) {
  if (!before) return active(after);
  const wasActive = active(before);
  if (wasActive !== active(after)) return true;
  return wasActive && regionDistance(before.lastKnownPosition, after.lastKnownPosition) > 0;
}

/** Возвращение к базовой задаче отменяет текущий приказ вместе с его обходом. */
export function resetGroupManeuver(awareness: GroupAwareness) {
  awareness.maneuver = { type: 'ordinary' };
  delete awareness.detour;
}

/** Угроза изменила положение или перестала участвовать в обходе. */
export function invalidateAvoidance(awareness: GroupAwareness) {
  delete awareness.detour;
  const { maneuver } = awareness;
  if (maneuver.type === 'flee' && maneuver.task === 'evade') delete maneuver.waypoint;
}

function rememberTargets(awareness: GroupAwareness, updates: Record<string, GroupAlert>) {
  const ids = Object.keys(updates).sort();
  let threatsChanged = false;
  let obstaclesChanged = false;
  for (const id of ids) {
    const before = awareness.observations[id];
    const after = updates[id];
    threatsChanged ||= influenceChanged(
      before,
      after,
      (record) => !hasElapsed(threatUntil(record), after.lastSeenAt),
    );
    obstaclesChanged ||= influenceChanged(before, after, (record) => isAvoided(id, record));
    awareness.observations[id] = after;
  }
  if (obstaclesChanged) invalidateAvoidance(awareness);
  if (threatsChanged) updateEscapeRoute(awareness, updates[ids[0]].lastSeenAt);
  return ids;
}

/** Запоминает все замеченные цели и только затем выбирает, от кого бежать или за кем гнаться. */
export function applyObservations(
  group: ManeuverGroup,
  position: RegionPoint,
  updates: Record<string, GroupAlert>,
  map: ManeuverMap,
): void {
  const { awareness, longTermGoal } = group;
  const seen = rememberTargets(awareness, updates);
  if (longTermGoal.type === 'escort' && longTermGoal.returning) return;
  setGroupManeuver(group, chooseGroupManeuver(group, position, seen, map));
}

/** Забывает одну цель и прекращает связанную с ней погоню или пересчитывает путь отхода. */
export function forgetObservation(awareness: GroupAwareness, id: string, time: number): void {
  const record = awareness.observations[id];
  // При удалении POI из мира оповещаются и те отряды, которые его не видели.
  if (!record) return;
  delete awareness.observations[id];
  if (isAvoided(id, record)) invalidateAvoidance(awareness);
  const current = awareness.maneuver;
  if (current.type === 'pursue' && current.targetId === id) {
    resetGroupManeuver(awareness);
  }
  // Дневной тик может удалить угрозу до пересчёта закрытого региона.
  // В этот момент срок свежести уже в прошлом, а задача ещё активна.
  const deadline = threatUntil(record);
  if (deadline === -Infinity) return;
  if (record.threat !== 'scripted') return finishChase(awareness, time);
  if (deadline >= Math.round(time) || !threatPositions(awareness, time).length)
    updateEscapeRoute(awareness, Math.min(time, deadline));
}
