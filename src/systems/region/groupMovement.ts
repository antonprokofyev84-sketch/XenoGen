/**
 * Исполняет движение отрядов NPC за один участок игрового времени. Сначала
 * prepareGroupMovement выбирает точки и скорости, по которым ищутся контакты.
 * Затем moveRegionGroups сдвигает все отряды на время до ближайшего события.
 * Так быстрый отряд не проскочит мимо цели между двумя обновлениями карты.
 */
import {
  GROUP_AREA_SEARCH_RADIUS,
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
  NPC_PACE_SPEED,
  REGION_POI_CONTACT_DISTANCE,
} from '@/data/region.rules';
import { chooseFleeTarget } from '@/systems/region/fleeSteering';
import { avoidanceWaypoint } from '@/systems/region/groupAvoidance';
import { groupWalkSpeed } from '@/systems/region/groupCharacteristics';
import { maneuverDestination, threatPositions } from '@/systems/region/groupManeuver';
import { preparePatrolWaypoint } from '@/systems/region/groupPatrol';
import { avoidancePositions } from '@/systems/region/groupReaction';
import { prepareRouteStop, routeDepartureTime } from '@/systems/region/groupRoute';
import { offsetOnMap, randomPointInRadius, regionDistance } from '@/systems/region/movement';
import { npcPace } from '@/systems/region/travelPace';
import type { NpcPace } from '@/systems/region/travelPace';
import { gameRng } from '@/systems/rolls/rng';
import type {
  GroupAwareness,
  GroupManeuver,
  RegionGroupSimulation,
} from '@/types/groupReaction.types';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type {
  MobileRegionPoi,
  RegionPoi,
  RegionPoiSnapshot,
  RegionPoint,
  RegionSize,
} from '@/types/region.types';

export function randomRegionPoint(size: RegionSize): RegionPoint {
  return { x: gameRng() * size.width, y: gameRng() * size.height };
}

export function groupSpeed(poi: MobileRegionPoi, pace: NpcPace = npcPace(poi.group)): number {
  return (
    groupWalkSpeed(poi.group) * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * NPC_PACE_SPEED[pace]
  );
}

/** Даже при совпавших позициях собеседник и игрок с закрытым входом недоступны для контакта. */
function waitsForContact(poi: RegionPoi, targetId: string, point: RegionPoint, heldPoiId?: string) {
  const blocked = targetId === heldPoiId || (targetId === PLAYER_REGION_ACTOR_ID && poi.entryBlock);
  return blocked && regionDistance(poi.position, point) === 0;
}

/** Обход ведёт только к своей цели. После смены манёвра старый поворот не используется. */
function nextWaypoint(
  poi: MobileRegionPoi,
  destination: RegionPoint | undefined,
  heldPoiId?: string,
) {
  if (!destination) return;
  const { maneuver, detour } = poi.group.awareness;
  if (
    maneuver.type === 'pursue' &&
    maneuver.task === 'moveToLastKnown' &&
    waitsForContact(poi, maneuver.targetId, destination, heldPoiId)
  )
    return;
  if (detour?.waypoint && regionDistance(destination, detour.destination) === 0)
    return detour.waypoint;
  return destination;
}

/** Чтение курса для карты не выбирает новых случайных точек. */
export function groupDestination(
  poi: MobileRegionPoi,
  map: Pick<RegionPoiSnapshot, 'activeBattles' | 'pois'>,
) {
  return nextWaypoint(poi, maneuverDestination(poi.group, poi.position, map));
}

function prepareOrdinaryWaypoint(
  poi: MobileRegionPoi,
  pois: Record<string, RegionPoi>,
  size: RegionSize,
  time: number,
): number | void {
  const {
    group: { longTermGoal: goal },
    position,
  } = poi;
  switch (goal.type) {
    case 'route': {
      prepareRouteStop(goal, pois, size);
      // Срок может наступить и по пути обратно после бегства.
      const departure = routeDepartureTime(goal);
      if (departure !== undefined) return (departure - time) / 60_000;
      return;
    }
    case 'stationary':
      return;
    case 'wander':
      goal.waypoint ??= randomRegionPoint(size);
      return;
    case 'escort':
    case 'patrol':
      return preparePatrolWaypoint(goal, position, pois, size);
  }
}

/** Одновременный контакт мог оставить второго преследователя внутри круга боя. */
function prepareBattleWait(
  maneuver: Extract<GroupManeuver, { type: 'waitForBattle' }>,
  position: RegionPoint,
  center: RegionPoint,
  size: RegionSize,
) {
  if (maneuver.waypoint) return;
  const distance = regionDistance(position, center);
  if (distance > REGION_POI_CONTACT_DISTANCE) return;
  const radius = REGION_POI_CONTACT_DISTANCE + 1;
  const dx = distance ? ((position.x - center.x) * radius) / distance : radius;
  const dy = distance ? ((position.y - center.y) * radius) / distance : 0;
  maneuver.waypoint = offsetOnMap(center, dx, dy, size);
}

/**
 * Точку поиска или бегства выбираем один раз на участок. Повторный расчёт
 * скорости до прибытия должен дать то же направление без нового броска.
 */
function prepareWaypoint(
  poi: MobileRegionPoi,
  pois: Record<string, RegionPoi>,
  size: RegionSize,
  time: number,
): number | void {
  const { group, position } = poi;
  const { awareness } = group;
  const maneuver = awareness.maneuver;
  switch (maneuver.type) {
    case 'ordinary':
      return prepareOrdinaryWaypoint(poi, pois, size, time);
    case 'waitForBattle':
      prepareBattleWait(maneuver, position, pois[maneuver.targetId].position, size);
      break;
    case 'pursue':
      if (maneuver.task === 'searchArea')
        maneuver.waypoint ??= randomPointInRadius(
          awareness.observations[maneuver.targetId].lastKnownPosition,
          GROUP_AREA_SEARCH_RADIUS,
          size,
          position,
        );
      break;
    case 'flee':
      if (maneuver.task === 'evade')
        maneuver.waypoint ??= chooseFleeTarget(
          position,
          size,
          [...threatPositions(awareness, time), ...avoidancePositions(awareness)],
          maneuver,
        );
      break;
  }
}

export function prepareDetour(
  awareness: GroupAwareness,
  position: RegionPoint,
  destination: RegionPoint | undefined,
  size: RegionSize,
) {
  if (!destination || awareness.maneuver.type === 'flee') {
    delete awareness.detour;
    return;
  }
  if (awareness.detour && regionDistance(awareness.detour.destination, destination) === 0) return;
  delete awareness.detour;
  const obstacles = avoidancePositions(awareness);
  if (!obstacles.length) return;
  const waypoint = avoidanceWaypoint(position, destination, obstacles, size);
  awareness.detour = { destination: { ...destination }, waypoint };
}

/** Скорость на прямом участке, до поворота или смены задачи. */
function course(poi: MobileRegionPoi, waypoint: RegionPoint | undefined) {
  if (!waypoint) return { minutes: Infinity, velocity: { x: 0, y: 0 }, pace: 'rest' as const };
  // На самой цели возможен контакт в нулевой момент.
  const distance = regionDistance(poi.position, waypoint);
  if (distance === 0) return { minutes: 0, velocity: { x: 0, y: 0 }, pace: 'rest' as const };
  const pace = npcPace(poi.group);
  const minutes = distance / groupSpeed(poi, pace);
  return {
    pace,
    minutes,
    velocity: {
      x: (waypoint.x - poi.position.x) / minutes,
      y: (waypoint.y - poi.position.y) / minutes,
    },
  };
}

export function groupCourse(
  poi: MobileRegionPoi,
  map: Pick<RegionPoiSnapshot, 'activeBattles' | 'pois'>,
) {
  return course(poi, groupDestination(poi, map));
}

interface GroupPath {
  group: RegionGroupSimulation;
  destination?: RegionPoint;
  waypoint?: RegionPoint;
  pace: NpcPace;
  velocity: Readonly<RegionPoint>;
  minutes: number;
}

export type GroupMovement = ReturnType<typeof prepareGroupMovement>;

/**
 * На весь участок фиксируем один курс. Для входа в бой нужна конечная цель, для
 * перемещения и всех пересечений — скорость в сторону ближайшего поворота.
 * Из полного снимка доступны и занятые боем якоря патрулей.
 */
export function prepareGroupMovement(
  snapshot: RegionPoiSnapshot,
  pois = snapshot.pois,
  time = snapshot.currentTime,
  heldPoiId?: string,
) {
  const { size } = snapshot;
  const paths: Record<string, GroupPath> = {};
  let minutes = Infinity;
  for (const id of Object.keys(pois).sort()) {
    const poi = pois[id];
    const group = poi.group;
    if (!group || id === heldPoiId) continue;
    const wait = prepareWaypoint(poi, snapshot.pois, size, time);
    if (wait !== undefined) minutes = Math.min(minutes, wait);
    const destination = maneuverDestination(group, poi.position, snapshot);
    prepareDetour(group.awareness, poi.position, destination, size);
    const waypoint = nextWaypoint(poi, destination, heldPoiId);
    const path = course(poi, waypoint);
    paths[id] = { group, destination, waypoint, ...path };
    minutes = Math.min(minutes, path.minutes);
  }
  return { pois, heldPoiId, paths, minutes, time };
}

/** Возвращает true, если при прибытии требуется новое наблюдение. */
function finishWaypoint(group: RegionGroupSimulation): boolean {
  const {
    awareness: { maneuver },
    longTermGoal: goal,
  } = group;
  switch (maneuver.type) {
    case 'assist':
      // Вступление разрешается вместе с контактами, в том числе при старте в центре боя.
      return false;
    case 'ordinary':
      if ('waypoint' in goal) delete goal.waypoint;
      return false;
    case 'pursue':
      if (maneuver.task === 'moveToLastKnown') return true;
      break;
    case 'flee':
      if (maneuver.task === 'withdraw') return true;
      break;
  }
  delete maneuver.waypoint;
  return false;
}

function moveToWaypoint(poi: RegionPoi, path: GroupPath, minutes: number): boolean {
  const { group, waypoint, velocity } = path;
  if (!waypoint) return false;
  // К моменту прибытия используем точную позицию, без погрешности интегрирования.
  if (path.minutes > minutes + 1e-9) {
    poi.position = {
      x: poi.position.x + velocity.x * minutes,
      y: poi.position.y + velocity.y * minutes,
    };
    return false;
  }
  poi.position = { ...waypoint };
  if (!group.awareness.detour?.waypoint) return true;
  // Промежуточный поворот не завершает маршрут.
  delete group.awareness.detour;
  return false;
}

/**
 * Передвигает группы на уже согласованное число минут. Возвращает ID отрядов,
 * которым нужна проверка при прибытии.
 */
export function moveRegionGroups({ pois, paths }: GroupMovement, minutes: number) {
  const arrivals = new Set<string>();
  for (const [id, path] of Object.entries(paths)) {
    if (!moveToWaypoint(pois[id], path, minutes)) continue;
    if (finishWaypoint(path.group)) arrivals.add(id);
  }
  return arrivals;
}
