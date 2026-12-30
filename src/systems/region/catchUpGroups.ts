/**
 * Рассчитывает, что успели сделать NPC за время, проведённое игроком вне карты.
 * В первые сутки используется тот же шаг групп, что и на открытой карте. Затем
 * новые встречи не ищем, но уже начатые бои, помощь и маршруты караванов продолжаются.
 * Вызывается из catchUpRegionDraft в systems/world/regionSimulation.ts.
 */
import { REGION_EXACT_CATCH_UP_MINUTES, REGION_STEP_GAME_MINUTES } from '@/data/region.rules';
import { availableRegionPois } from '@/systems/region/groupBattle';
import { nextChaseBoundary } from '@/systems/region/groupChase';
import { resumeWaitingGroups } from '@/systems/region/groupContacts';
import { updateEscortReturns } from '@/systems/region/groupEscort';
import { resetGroupManeuver } from '@/systems/region/groupManeuver';
import { groupSpeed, prepareGroupMovement } from '@/systems/region/groupMovement';
import type { GroupMovement } from '@/systems/region/groupMovement';
import {
  approximatePatrolPosition,
  patrolAnchorId,
  patrolArea,
} from '@/systems/region/groupPatrol';
import { planGroupStep, planGroupTravel } from '@/systems/region/groupStep';
import { clampRegionPoint } from '@/systems/region/movement';
import { gameRng } from '@/systems/rolls/rng';
import type { GroupAwareness } from '@/types/groupReaction.types';
import type {
  RegionGroupGoal,
  RegionPoiSnapshot,
  RegionPoint,
  RegionSize,
} from '@/types/region.types';

function wanderPosition(
  position: RegionPoint,
  size: RegionSize,
  travelDistance: number,
): RegionPoint {
  if (travelDistance === 0) return position;
  const angle = gameRng() * 2 * Math.PI;
  const distance =
    Math.sqrt(gameRng()) * Math.min(travelDistance, Math.hypot(size.width, size.height));
  return clampRegionPoint(
    {
      x: position.x + Math.cos(angle) * distance,
      y: position.y + Math.sin(angle) * distance,
    },
    size,
  );
}

function clearTacticalOrders(awareness: GroupAwareness, currentTime: number) {
  resetGroupManeuver(awareness);
  delete awareness.battleAlarms;
  for (const [id, record] of Object.entries(awareness.observations)) {
    if ((record.action !== 'neutral' || record.threat) && (record.ignoreUntil ?? 0) <= currentTime)
      delete awareness.observations[id];
  }
}

/** Обычный патруль обходит уже достигнутую за время отсутствия позицию якоря. */
function ordinaryPosition(
  goal: RegionGroupGoal,
  position: RegionPoint,
  { pois, size }: RegionPoiSnapshot,
  distance: number,
): RegionPoint {
  if ('waypoint' in goal) delete goal.waypoint;
  switch (goal.type) {
    case 'route':
    case 'stationary':
      return position;
    case 'escort':
    case 'patrol': {
      const { center, radius } = patrolArea(goal, pois);
      return approximatePatrolPosition(position, center, radius, distance, size);
    }
    case 'wander':
      return wanderPosition(position, size, distance);
  }
}

/**
 * На залпе охрана выбирает выход от достигнутой позиции. Поэтому путь вслед
 * за участником боя или подкреплением, как и за рейсом, ведём по участкам.
 * Валидатор исключает циклы даже у цепочек сопровождения.
 */
function followsTimedAnchor(goal: RegionGroupGoal, available: RegionPoiSnapshot['pois']): boolean {
  const id = patrolAnchorId(goal);
  if (id === undefined) return false;
  if (!available[id]) return true; // Якорь уже в бою.
  const anchor = available[id].group;
  if (!anchor) return false;
  return (
    anchor.longTermGoal.type === 'route' ||
    anchor.awareness.maneuver.type === 'assist' ||
    followsTimedAnchor(anchor.longTermGoal, available)
  );
}

/** У поста, совпавшего с движущимся якорем, нет собственной точки прибытия. */
function nextPostUpdate({ paths }: GroupMovement) {
  for (const { group, waypoint } of Object.values(paths)) {
    if (waypoint || group.awareness.maneuver.type !== 'ordinary') continue;
    const anchorId = patrolAnchorId(group.longTermGoal);
    if (anchorId === undefined) continue;
    const anchor = paths[anchorId];
    if (anchor && anchor.pace !== 'rest') return REGION_STEP_GAME_MINUTES;
  }
  return Infinity;
}

/**
 * Для долгого отсутствия пропускает промежутки до следующего важного события.
 * Положение свободного отряда можно оценить по пройденному пути в конце интервала.
 * У каравана и спешащей на помощь группы важен сам момент прибытия, их двигаем по пути.
 */
function approximateRemainingTime(
  snapshot: RegionPoiSnapshot,
  startTime: number,
  heldPoiId?: string,
): void {
  const { pois, activeBattles, currentTime } = snapshot;
  // После первых суток у всех полный запас, включая собеседника и участников боя.
  // Восстанавливаем его до выбора скорости подкреплений и охраны.
  for (const { group } of Object.values(pois)) {
    if (group) group.stamina = group.maxStamina;
  }

  // Отложить можно только движение без дальнейших событий до конца интервала.
  // Победитель получает остаток пути после залпа, остальные — с начала расчёта.
  const distances: Record<string, number> = {};
  function preciseMovers(available: RegionPoiSnapshot['pois'], time: number) {
    const precise: RegionPoiSnapshot['pois'] = {};
    for (const [id, poi] of Object.entries(available)) {
      if (!poi.group || Object.hasOwn(distances, id)) continue;
      const { awareness, longTermGoal: goal } = poi.group;
      const task = awareness.maneuver.type;
      if (id === heldPoiId || task === 'waitForBattle' || task === 'assist') {
        precise[id] = poi;
      } else if (goal.type === 'route' || followsTimedAnchor(goal, available)) {
        clearTacticalOrders(awareness, time);
        precise[id] = poi;
      } else {
        // Учитываем только передышки, действующие в конце отложенного пути.
        clearTacticalOrders(awareness, currentTime);
        distances[id] = groupSpeed(poi, 'normal') * ((currentTime - time) / 60_000);
      }
    }
    return precise;
  }

  // Между пересчётами мир мог отменить бой, в котором уцелела цель преследования.
  let available = availableRegionPois(pois, activeBattles);
  resumeWaitingGroups(snapshot, available, startTime, heldPoiId);
  let time = startTime;
  while (time < currentTime) {
    const precise = preciseMovers(available, time);
    updateEscortReturns(available, pois, heldPoiId);
    const movement = prepareGroupMovement(snapshot, precise, time, heldPoiId);
    const step = planGroupTravel(snapshot, available, movement, 'approximate');
    const minutes = Math.min((currentTime - time) / 60_000, step.minutes, nextPostUpdate(movement));
    step.finish(minutes);
    time = Math.min(currentTime, time + minutes * 60_000);
    available = availableRegionPois(pois, activeBattles);
  }
  // Валидатор исключает циклы. Сначала определяем итоговую позицию якоря, затем патруля.
  function place(id: string) {
    if (!Object.hasOwn(distances, id)) return;
    const poi = pois[id];
    // У отложенных групп и их якорей нет боёв и выхода до конца интервала.
    const goal = poi.group!.longTermGoal;
    const anchorId = patrolAnchorId(goal);
    if (anchorId !== undefined) place(anchorId);
    poi.position = ordinaryPosition(goal, poi.position, snapshot, distances[id]);
    delete distances[id];
  }
  for (const id of Object.keys(distances).sort()) place(id);
  // На последней границе уже известны и позиции свободных групп, и исходы боёв.
  updateEscortReturns(available, pois, heldPoiId);
}

/**
 * snapshot.currentTime уже указывает на конец пропущенного интервала. Восстанавливаем
 * начало по minutes. Как на открытой карте, шаг записывает потери и уходы в снимок.
 * Полуночные события проводит вызывающий код.
 */
export function catchUpGroups(
  snapshot: RegionPoiSnapshot,
  minutes: number,
  heldPoiId?: string,
  backgroundSince?: number,
): void {
  let time = Math.round(snapshot.currentTime - minutes * 60_000);
  // Граница отсчитывается от ухода с карты, даже если часть отсутствия уже рассчитана.
  const exactEnd = Math.max(
    time,
    (backgroundSince ?? time) + REGION_EXACT_CATCH_UP_MINUTES * 60_000,
  );
  // Полные шаги вычитаем в мс. При вычитании 0.1 минуты последний шаг мог
  // укоротиться и сдвинуть момент смены точки обхода охраны.
  let remainingMs = Math.min(minutes * 60_000, exactEnd - time);
  while (remainingMs > 0) {
    const stepMs = Math.min(REGION_STEP_GAME_MINUTES * 60_000, remainingMs);
    remainingMs -= stepMs;
    let budget = stepMs / 60_000;
    while (budget > 1e-9) {
      const step = planGroupStep(snapshot, heldPoiId, time);
      const boundary = nextChaseBoundary(step.movement);
      const duration = Math.min(budget, step.minutes, boundary.minutes);
      const crossings = boundary.minutes <= duration + 1e-9 ? boundary.crossings : undefined;
      step.finish(duration, undefined, crossings);
      budget -= duration;
      time += duration * 60_000;
    }
  }
  if (exactEnd < snapshot.currentTime) approximateRemainingTime(snapshot, exactEnd, heldPoiId);
}
