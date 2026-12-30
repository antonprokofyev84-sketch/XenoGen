/**
 * NPC замечает охоту за собой при успешной разведке. Для игрока достаточно
 * пересечения безопасной дистанции, в том числе когда движется только NPC.
 */
import { GROUP_SAFE_DISTANCE } from '@/data/region.rules';
import { resolveActorRelation } from '@/systems/region/actors';
import { safeClearance } from '@/systems/region/groupAvoidance';
import {
  finishChase,
  invalidateAvoidance,
  setGroupManeuver,
  startEvasion,
} from '@/systems/region/groupManeuver';
import type { GroupMovement } from '@/systems/region/groupMovement';
import { checkChase } from '@/systems/region/groupReaction';
import { firstContactTime, regionDistance } from '@/systems/region/movement';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { GroupAlert, RegionActor, RegionGroupSimulation } from '@/types/groupReaction.types';
import type { RegionPoi, RegionPoiSnapshot, RegionPoint } from '@/types/region.types';

type Pois = RegionPoiSnapshot['pois'];
export type ChaseCrossing = { id: string; targetId: string; entering: boolean };
type MovingPlayer = { position: RegionPoint; velocity: RegionPoint };

/** У приказа сцены свой срок даже при сохранённом намерении от прошлой встречи. */
function reactsToChase(record: GroupAlert) {
  return (
    record.threat !== 'scripted' &&
    record.intent !== null &&
    record.intent !== 'sympathetic' &&
    record.action !== 'attack' &&
    record.ignoreUntil === undefined &&
    record.chaseResponse !== 'stay'
  );
}

/** Касание не является входом. Обход и погоня используют один допуск на границе. */
function entryTime(offset: RegionPoint, velocity: RegionPoint) {
  if (Math.hypot(offset.x, offset.y) < safeClearance) return 0;
  if (offset.x * velocity.x + offset.y * velocity.y >= 0) return Infinity;
  const closest =
    Math.abs(offset.x * velocity.y - offset.y * velocity.x) / Math.hypot(velocity.x, velocity.y);
  if (closest >= safeClearance) return Infinity;
  return firstContactTime(offset, velocity, GROUP_SAFE_DISTANCE);
}

function crossingTime(
  position: RegionPoint,
  course: RegionPoint,
  targetId: string,
  record: GroupAlert,
  player?: MovingPlayer,
) {
  if (!reactsToChase(record)) return Infinity;
  const visible = targetId === PLAYER_REGION_ACTOR_ID && !record.lostSight ? player : undefined;
  if (!record.threat && !visible) return Infinity;
  const center = visible ? visible.position : record.lastKnownPosition;
  const offset = { x: position.x - center.x, y: position.y - center.y };
  const velocity = visible
    ? { x: course.x - visible.velocity.x, y: course.y - visible.velocity.y }
    : course;
  return record.threat ? exitTime(offset, velocity, visible) : entryTime(offset, velocity);
}

function exitTime(offset: RegionPoint, velocity: RegionPoint, player?: MovingPlayer) {
  if (!player && Math.hypot(offset.x, offset.y) >= safeClearance) return 0;
  // Разворот наружу в точке входа не должен породить второе событие в ту же отметку.
  const exit = firstContactTime(offset, velocity, GROUP_SAFE_DISTANCE, 'leave');
  return exit < 1e-9 ? Infinity : exit;
}

/** Для преследующего NPC расстояние не отменяет угрозу, пока не замечена остановка. */
export function nextChaseBoundary({ pois, paths }: GroupMovement, player?: MovingPlayer) {
  let minutes = Infinity;
  const crossings: ChaseCrossing[] = [];
  for (const [id, path] of Object.entries(paths)) {
    const poi = pois[id];
    const { observations } = path.group.awareness;
    for (const [targetId, record] of Object.entries(observations)) {
      if (record.threat === 'pursuit') continue;
      const time = crossingTime(poi.position, path.velocity, targetId, record, player);
      if (!Number.isFinite(time) || time > minutes + 1e-9) continue;
      if (time < minutes - 1e-9) crossings.length = 0;
      minutes = Math.min(minutes, time);
      crossings.push({ id, targetId, entering: !record.threat });
    }
  }
  return { minutes, crossings };
}

interface ObservationBatch {
  actor: RegionActor;
  group: RegionGroupSimulation;
  seen: RegionActor[];
}

// Число — отношение к преследователю, null — заметили, что он прекратил погоню.
type Signals = Record<string, Record<string, number | null>>;

function addSignal(signals: Signals, id: string, targetId: string, relation: number | null) {
  (signals[id] ??= {})[targetId] = relation;
}

function crossingSignals(free: Pois, crossings: readonly ChaseCrossing[]) {
  const signals: Signals = {};
  for (const { id, targetId, entering } of crossings) {
    // Группа могла вступить в бой, а память — истечь в момент пересечения.
    const group = free[id]?.group;
    if (!group) continue;
    const record = group.awareness.observations[targetId];
    if (!record || !reactsToChase(record)) continue;
    if (entering && record.lostSight) continue;
    addSignal(signals, id, targetId, entering ? group.reputation : null);
  }
  return signals;
}

function seenPursuit(
  free: Pois,
  { actor, group }: ObservationBatch,
  target: RegionActor,
  heldPoiId?: string,
) {
  if (target.id === PLAYER_REGION_ACTOR_ID)
    return regionDistance(actor.position, target.position) < safeClearance
      ? group.reputation
      : null;
  const pursuit = free[target.id].group?.awareness.maneuver;
  if (target.id === heldPoiId || pursuit?.type !== 'pursue' || pursuit.targetId !== actor.id)
    return null;
  return resolveActorRelation(actor, target, group.reputation);
}

function endPursuit(poi: RegionPoi, targetId: string, time: number) {
  // Сигнал остановки относится к записи в памяти свободной группы.
  const { awareness } = poi.group!;
  const record = awareness.observations[targetId];
  if (
    targetId !== PLAYER_REGION_ACTOR_ID &&
    regionDistance(poi.position, record.lastKnownPosition) < safeClearance
  ) {
    record.threat = 'proximity';
    return;
  }
  delete record.threat;
  invalidateAvoidance(awareness);
  finishChase(awareness, time);
}

function applySignals(
  poi: RegionPoi,
  signals: Signals[string],
  time: number,
  snapshot: RegionPoiSnapshot,
) {
  // Сигналы поступают только от свободных групп со своей памятью.
  const group = poi.group!;
  const { awareness } = group;
  for (const targetId of Object.keys(signals).sort()) {
    const relation = signals[targetId];
    const record = awareness.observations[targetId];
    if (relation === null) {
      endPursuit(poi, targetId, time);
    } else if (checkChase(group, record, relation)) {
      if (!record.threat) invalidateAvoidance(awareness);
      record.threat = targetId === PLAYER_REGION_ACTOR_ID ? 'proximity' : 'pursuit';
    }
  }
  if (Object.values(awareness.observations).some(activeChase))
    setGroupManeuver(group, startEvasion(group, poi.position, snapshot));
}

/** Сначала фиксируем все погони. Только затем меняем манёвры в порядке ID. */
export function resolveChases(
  free: Pois,
  batches: readonly ObservationBatch[],
  crossings: readonly ChaseCrossing[],
  time: number,
  snapshot: RegionPoiSnapshot,
  heldPoiId?: string,
) {
  const signals = crossingSignals(free, crossings);
  for (const batch of batches) observePursuits(free, batch, signals, heldPoiId);
  for (const id of Object.keys(signals).sort()) applySignals(free[id], signals[id], time, snapshot);
}

function observePursuits(
  free: Pois,
  batch: ObservationBatch,
  signals: Signals,
  heldPoiId?: string,
) {
  const id = batch.actor.id;
  for (const target of batch.seen) {
    const record = batch.group.awareness.observations[target.id];
    if (!reactsToChase(record)) continue;
    // Момент пересечения игроком границы точнее замера дистанции при разведке.
    if (target.id === PLAYER_REGION_ACTOR_ID && signals[id]?.[target.id] !== undefined) continue;
    const relation = seenPursuit(free, batch, target, heldPoiId);
    if (relation !== null || record.threat) addSignal(signals, id, target.id, relation);
  }
}

/** Передышка снимает обычную погоню. У приказа сцены свой срок. */
function activeChase(record: GroupAlert) {
  return record.threat === 'proximity' || record.threat === 'pursuit';
}
