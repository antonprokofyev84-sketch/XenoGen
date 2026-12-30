/**
 * Ведёт разведку со стороны NPC. Определяет, когда искать новые цели, проверять
 * уже замеченные и забывать старые. После движения groupStep.ts передаёт сюда
 * свободные отряды. За выбор манёвра по результатам наблюдения отвечает
 * groupManeuver.ts, за реакцию на обнаруженное сражение — groupAssistance.ts.
 */
import {
  GROUP_AREA_SEARCH_MINUTES,
  GROUP_OBSERVE_INTERVAL_GAME_MINUTES,
  SCOUT_INTERVAL_GAME_MINUTES,
} from '@/data/region.rules';
import { createRegionActors, resolveActorRelation, sameCaravan } from '@/systems/region/actors';
import type { ActivePlayer } from '@/systems/region/actors';
import { observeBattles } from '@/systems/region/groupAssistance';
import { availableRegionPois } from '@/systems/region/groupBattle';
import { resolveChases } from '@/systems/region/groupChase';
import type { ChaseCrossing } from '@/systems/region/groupChase';
import { updateEscortReturns } from '@/systems/region/groupEscort';
import {
  applyObservations,
  forgetBattleAlarm,
  forgetObservation,
  resetGroupManeuver,
  setGroupManeuver,
  threatUntil,
  updateEscapeRoute,
} from '@/systems/region/groupManeuver';
import { hasElapsed, observeContact } from '@/systems/region/groupObservation';
import { availableGuards, knownSupport } from '@/systems/region/groupSupport';
import { regionDistance } from '@/systems/region/movement';
import { nextRegionTick } from '@/systems/region/regionTime';
import { rollDetection } from '@/systems/region/scouting';
import type {
  GroupAlert,
  GroupAwareness,
  GroupManeuver,
  RegionActor,
  RegionGroupSimulation,
} from '@/types/groupReaction.types';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { RegionPoi, RegionPoiSnapshot } from '@/types/region.types';

function taskDeadline(maneuver: GroupManeuver): number {
  return 'until' in maneuver ? maneuver.until : Infinity;
}

/** Срок задачи, свежесть угроз и сама память заканчиваются независимо. */
export function expireGroupAlerts(
  pois: Record<string, RegionPoi>,
  currentTime: number,
  startTime = currentTime,
): void {
  for (const poi of Object.values(pois)) {
    if (poi.group === undefined) continue;
    const { awareness } = poi.group;
    if (hasElapsed(taskDeadline(awareness.maneuver), currentTime)) {
      resetGroupManeuver(awareness);
    }
    for (const id in awareness.battleAlarms) {
      if (!pois[id] || hasElapsed(awareness.battleAlarms[id].until, currentTime))
        forgetBattleAlarm(awareness, id, currentTime);
    }
    expireObservations(awareness, pois, currentTime, startTime);
  }
}

function expireObservations(
  awareness: GroupAwareness,
  pois: Record<string, RegionPoi>,
  currentTime: number,
  startTime: number,
): void {
  for (const [targetId, observation] of Object.entries(awareness.observations)) {
    const removed = targetId !== PLAYER_REGION_ACTOR_ID && pois[targetId] === undefined;
    if (removed || hasElapsed(observation.until, currentTime)) {
      forgetObservation(awareness, targetId, currentTime);
      continue;
    }
    const deadline = threatUntil(observation);
    if (!hasElapsed(deadline, startTime) && hasElapsed(deadline, currentTime))
      updateEscapeRoute(awareness, currentTime);
  }
}

/** Только при уклонении истечение краткой угрозы меняет курс раньше конца памяти. */
function observationDeadline(record: GroupAlert, maneuver: GroupManeuver, time: number) {
  if (maneuver.type !== 'flee' || maneuver.task !== 'evade') return record.until;
  const until = threatUntil(record);
  return hasElapsed(until, time) ? record.until : until;
}

/**
 * Возвращает минуты до ближайшего изменения, которое может повлиять на движение.
 * Например, посреди длинной погони может истечь память о цели или наступить проверка
 * её новой позиции. На этом времени groupStep прерывает прямолинейное движение.
 */
export function nextGroupAwarenessEvent(
  pois: Record<string, RegionPoi>,
  currentTime: number,
  observe = true,
): number {
  let deadline = Infinity;
  const searchAt = nextRegionTick(currentTime, SCOUT_INTERVAL_GAME_MINUTES);
  const observeAt = nextRegionTick(currentTime, GROUP_OBSERVE_INTERVAL_GAME_MINUTES);
  for (const { group } of Object.values(pois)) {
    if (!group) continue;
    const { maneuver, observations, battleAlarms } = group.awareness;
    deadline = Math.min(deadline, taskDeadline(maneuver));
    for (const id in battleAlarms) deadline = Math.min(deadline, battleAlarms[id].until);
    const scouting = observe && group.scout;
    if (scouting) deadline = Math.min(deadline, searchAt);
    for (const observation of Object.values(observations)) {
      if (scouting) deadline = Math.min(deadline, observeAt);
      deadline = Math.min(deadline, observationDeadline(observation, maneuver, currentTime));
    }
  }
  return Math.max(0, (deadline - currentTime) / 60_000);
}

/**
 * На последней известной позиции преследователь проверяет цель ещё раз. Если она
 * ушла незамеченной, отряд некоторое время прочёсывает окрестности.
 */
function arriveAtWaypoint(group: RegionGroupSimulation, currentTime: number): string | undefined {
  const { awareness } = group;
  const { maneuver } = awareness;
  // Сигнал о нападении в момент прибытия уже заменил прежнюю задачу.
  if (
    maneuver.type === 'waitForBattle' ||
    maneuver.type === 'assist' ||
    (maneuver.type === 'flee' && maneuver.task === 'evade')
  )
    return;
  if (maneuver.type !== 'pursue') {
    resetGroupManeuver(awareness);
    return;
  }
  const { targetId } = maneuver;
  // Поиск не расходует RNG до движения. Успех в том же шаге сразу вернёт погоню.
  setGroupManeuver(group, {
    type: 'pursue',
    task: 'searchArea',
    targetId,
    until: Math.min(
      awareness.observations[targetId].until,
      Math.round(currentTime) + GROUP_AREA_SEARCH_MINUTES * 60_000,
    ),
  });
  return targetId;
}

interface ObservationChecks {
  search: boolean;
  known: Set<string>;
}

function shouldObserve(
  actor: RegionActor,
  target: RegionActor,
  previous: GroupAlert | undefined,
  checks: ObservationChecks,
  currentTime: number,
): boolean {
  if (sameCaravan(actor, target)) return false;
  if (target.id === PLAYER_REGION_ACTOR_ID && (previous?.ignoreUntil ?? 0) > currentTime)
    return false;
  return checks.known.has(target.id) || (checks.search && previous === undefined);
}

/** Один результат на пару, даже когда совпали поиск, наблюдение и прибытие. */
function detectTargets(
  actor: RegionActor,
  group: RegionGroupSimulation,
  targets: RegionActor[],
  checks: ObservationChecks,
  currentTime: number,
): RegionActor[] {
  // В очередь проверок входят только группы с автоматическим обнаружением.
  const scout = group.scout!;
  return targets.filter((target) => {
    const previous = group.awareness.observations[target.id];
    if (!shouldObserve(actor, target, previous, checks, currentTime)) return false;
    const roll = rollDetection(scout, regionDistance(actor.position, target.position));
    const detected = roll !== undefined && roll >= target.discoveryDifficulty;
    if (!detected && target.id === PLAYER_REGION_ACTOR_ID && previous?.intent)
      previous.lostSight = true;
    return detected;
  });
}

function observeTargets(
  actor: RegionActor,
  group: RegionGroupSimulation,
  seen: RegionActor[],
  guards: ReturnType<typeof availableGuards>,
  currentTime: number,
  { pois, activeBattles }: RegionPoiSnapshot,
): void {
  if (!seen.length) return;
  const updates: Record<string, GroupAlert> = {};
  for (const target of seen) {
    const relation = resolveActorRelation(actor, target, group.reputation);
    const previous = group.awareness.observations[target.id];
    const support = previous
      ? undefined
      : knownSupport(guards, target, group.awareness, currentTime, seen);
    updates[target.id] = observeContact(group, target, relation, currentTime, previous, {
      guards: support,
    });
  }
  const goal = group.longTermGoal;
  const escortCenter = goal.type === 'escort' ? pois[goal.escortTargetId].position : undefined;
  applyObservations(group, actor.position, updates, {
    escortCenter,
    activeBattles,
    pois,
  });
}

function observationChecks(
  group: RegionGroupSimulation,
  search: boolean,
  observeKnown: boolean,
  arrivedTarget?: string,
): ObservationChecks | undefined {
  if (!group.scout) return;
  // Запоминаем пары до истечения памяти. Прибытие и плановая проверка дают один бросок.
  const known = new Set(observeKnown ? Object.keys(group.awareness.observations) : []);
  if (arrivedTarget !== undefined) known.add(arrivedTarget);
  if (search || known.size) return { search, known };
}

function collectObservationChecks(
  observers: RegionPoiSnapshot['pois'],
  startTime: number,
  currentTime: number,
  arrivals: ReadonlySet<string>,
  heldPoiId?: string,
) {
  const search = hasElapsed(nextRegionTick(startTime, SCOUT_INTERVAL_GAME_MINUTES), currentTime);
  const observeKnown = hasElapsed(
    nextRegionTick(startTime, GROUP_OBSERVE_INTERVAL_GAME_MINUTES),
    currentTime,
  );
  const due: { id: string; group: RegionGroupSimulation; checks: ObservationChecks }[] = [];
  if (!search && !observeKnown && !arrivals.size) return due;
  for (const id of Object.keys(observers).sort()) {
    const group = observers[id].group;
    if (!group || id === heldPoiId) continue;
    const target = arrivals.has(id) ? arriveAtWaypoint(group, currentTime) : undefined;
    const checks = observationChecks(group, search, observeKnown, target);
    if (checks) due.push({ id, group, checks });
  }
  return due;
}

interface ObservationStep {
  observers?: RegionPoiSnapshot['pois'];
  player?: ActivePlayer;
  arrivals?: ReadonlySet<string>;
  heldPoiId?: string;
  crossings?: readonly ChaseCrossing[];
}

/**
 * После движения определяет, кому пора провести разведку, и удаляет истёкшие записи.
 * Новые наблюдения делают только свободные отряды. При общем поиске они также
 * проверяют, не нужна ли помощь своим в уже начавшемся бою.
 */
export function advanceGroupAwareness(
  snapshot: RegionPoiSnapshot,
  minutes: number,
  currentTime: number,
  {
    observers = availableRegionPois(snapshot.pois, snapshot.activeBattles),
    player,
    arrivals = new Set(),
    heldPoiId,
    crossings = [],
  }: ObservationStep = {},
): void {
  const startTime = currentTime - minutes * 60_000;
  const due = collectObservationChecks(observers, startTime, currentTime, arrivals, heldPoiId);
  // Истёкшая запись не сохраняет реакцию при совпавшем повторном наблюдении.
  // Вступившая в бой цель недоступна для наблюдения, но память о ней ещё действует.
  expireGroupAlerts(snapshot.pois, currentTime, startTime);
  const batches = due.length
    ? observeGroups(snapshot, observers, due, currentTime, player, heldPoiId)
    : [];
  if (batches.length || crossings.length)
    resolveChases(observers, batches, crossings, currentTime, snapshot, heldPoiId);
}

function observeGroups(
  snapshot: RegionPoiSnapshot,
  observers: RegionPoiSnapshot['pois'],
  due: ReturnType<typeof collectObservationChecks>,
  currentTime: number,
  player?: ActivePlayer,
  heldPoiId?: string,
) {
  const actors = createRegionActors(observers, player);
  const targets = Object.keys(actors)
    .sort()
    .map((id) => actors[id]);
  // Сначала все броски разведки на этой отметке. Число бросков на действие
  // одной группы не должно менять обнаружение у остальных.
  const batches = due.map(({ id, group, checks }) => ({
    actor: actors[id],
    group,
    seen: detectTargets(actors[id], group, targets, checks, currentTime),
  }));
  const guards = availableGuards(observers, heldPoiId);
  for (const { actor, group, seen } of batches)
    observeTargets(actor, group, seen, guards, currentTime, snapshot);
  for (const { id, group, checks } of due) {
    if (checks.search && snapshot.activeBattles.length) observeBattles(snapshot, actors[id], group);
  }
  updateEscortReturns(observers, snapshot.pois, heldPoiId);
  return batches;
}
