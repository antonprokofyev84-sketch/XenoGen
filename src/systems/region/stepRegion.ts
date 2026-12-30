/**
 * Один участок движения или отдыха на открытой карте. RegionController выделяет
 * игровые минуты, а stepRegion согласует движение партии с событиями NPC из groupStep.
 * Изменения остаются в RegionSimulation до синхронизации с основным стором.
 */
import { SCOUT_INTERVAL_GAME_MINUTES } from '@/data/region.rules';
import type { REGION_SCOUT_AUTO_PAUSE } from '@/data/region.rules';
import { applyStaminaDelta, restingStaminaRecovery } from '@/systems/characters/stamina';
import { nextChaseBoundary } from '@/systems/region/groupChase';
import type { GroupMovement } from '@/systems/region/groupMovement';
import { planGroupStep } from '@/systems/region/groupStep';
import { poiContactTime, regionDistance } from '@/systems/region/movement';
import { arriveAtTarget, isCamp, isResting, setCamp } from '@/systems/region/playerCommands';
import {
  canInterceptPlayer,
  hasReachedPlayer,
  nextPlayerIntercept,
} from '@/systems/region/playerIntercept';
import { scoutRegionPois } from '@/systems/region/playerScouting';
import { nextRegionTick, nextTimeBoundary } from '@/systems/region/regionTime';
import { playerTravelSpeed } from '@/systems/region/travelPace';
import type {
  RegionInterceptCommand,
  RegionPauseReason,
  RegionPoint,
  RegionSimulation,
} from '@/types/region.types';

const ZERO_VELOCITY = { x: 0, y: 0 };

function courseToPoint(from: RegionPoint, to: RegionPoint, speed: number) {
  const distance = regionDistance(from, to);
  // Выбранный POI может уже совпадать с отрядом в начале участка.
  if (distance === 0) return { velocity: ZERO_VELOCITY, minutes: 0 };
  return {
    minutes: distance / speed,
    velocity: {
      x: ((to.x - from.x) / distance) * speed,
      y: ((to.y - from.y) / distance) * speed,
    },
  };
}

/** Скорость партии и время до прибытия или конца отдыха на текущем участке. */
function partyCourse(simulation: RegionSimulation, movement: GroupMovement) {
  const { partyActivity: target, partyPosition: from, currentTime } = simulation;
  if (!target || isCamp(target)) {
    const minutes = isResting(target) ? (target.until - currentTime) / 60_000 : Infinity;
    return { velocity: ZERO_VELOCITY, minutes };
  }

  const speed = playerTravelSpeed(simulation);
  switch (target.type) {
    case 'point':
      return courseToPoint(from, target.position, speed);
    case 'poi': {
      const { position } = simulation.pois[target.poiId];
      const { velocity } = courseToPoint(from, position, speed);
      const targetVelocity = movement.paths[target.poiId]?.velocity ?? ZERO_VELOCITY;
      return { velocity, minutes: poiContactTime(from, velocity, position, targetVelocity) };
    }
  }
}

function recoverPartyStamina(simulation: RegionSimulation, startTime: number): void {
  // Симуляция использует дробные миллисекунды, а мир хранит целые.
  // Округляем обе отметки, чтобы синхронизация с миром
  // не влияла на количество восстановленной выносливости.
  const elapsedMs = Math.round(simulation.currentTime) - Math.round(startTime);
  const recovery = restingStaminaRecovery(elapsedMs / 60_000);
  for (const member of simulation.members) {
    const next = applyStaminaDelta(member.stamina, recovery, member.maxStamina);
    const whole = Math.round(next);
    // Убираем только погрешность сложения у целой цены действия, сохраняя дробные SP.
    member.stamina = Math.abs(next - whole) < 1e-9 ? Math.min(whole, member.maxStamina) : next;
  }
}

function advanceParty(
  simulation: RegionSimulation,
  velocity: RegionPoint,
  elapsed: number,
  nextTick: number,
): RegionPauseReason | null {
  const { partyPosition, partyActivity, currentTime: startTime } = simulation;
  simulation.partyPosition = {
    x: partyPosition.x + velocity.x * elapsed,
    y: partyPosition.y + velocity.y * elapsed,
  };
  simulation.currentTime += elapsed * 60_000;
  const resting = isResting(partyActivity);
  // Дробные участки NPC могут оставить до срока долю миллисекунды, как и у границы слота.
  const restCompleted = resting && Math.round(partyActivity.until - simulation.currentTime) <= 0;
  if (restCompleted) {
    simulation.currentTime = partyActivity.until;
    setCamp(simulation, 'idle');
  }
  if (Math.round(simulation.currentTime) >= nextTick) simulation.currentTime = nextTick;
  if (resting) recoverPartyStamina(simulation, startTime);
  return restCompleted ? { type: 'restCompleted' } : null;
}

function resolveMovementPause(
  simulation: RegionSimulation,
  arrived: boolean,
  freeAtContact: RegionSimulation['pois'],
): RegionPauseReason | null {
  const target = simulation.partyActivity;
  if (!target || isCamp(target)) return null;
  // Цель потеряна, если она ушла с карты или вступила в бой, даже на последний залп.
  if (target.type === 'poi' && !freeAtContact[target.poiId]) {
    simulation.partyActivity = null;
    return { type: 'targetLost' };
  }
  return arrived ? arriveAtTarget(simulation, target) : null;
}

/** После боёв и наблюдений преследователь мог исчезнуть или выбрать другую цель. */
function resolveInterception(
  { currentTime, pois, partyPosition }: RegionSimulation,
  pursuers: readonly string[],
  boundary: number,
  scoutDue: boolean,
): RegionInterceptCommand | null {
  // При смене слота расписание проверит мир после применения событий.
  const checkContact = currentTime === boundary ? hasReachedPlayer : canInterceptPlayer;
  const poiIds = pursuers.filter((id) => pois[id] && checkContact(pois[id], partyPosition)).sort();
  return poiIds.length ? { type: 'intercept', poiIds, scoutDue } : null;
}

/**
 * Продвигает игрока и NPC на одинаковое время до ближайшего события. Возвращает
 * фактически потраченные минуты, причину остановки и возможный перехват. Если
 * времени осталось больше, контроллер может вызвать stepRegion ещё раз.
 */
export function stepRegion(
  simulation: RegionSimulation,
  minutes: number,
  {
    boundary = nextTimeBoundary(simulation.currentTime),
    autoPause,
  }: { boundary?: number; autoPause?: typeof REGION_SCOUT_AUTO_PAUSE } = {},
): {
  minutes: number;
  pauseReason: RegionPauseReason | null;
  interception: RegionInterceptCommand | null;
} {
  const groups = planGroupStep(simulation);
  const party = partyCourse(simulation, groups.movement);
  const position = simulation.partyPosition;
  const { minutes: contact, pursuers } = nextPlayerIntercept(
    groups.movement,
    position,
    party.velocity,
  );
  const chase = nextChaseBoundary(groups.movement, { position, velocity: party.velocity });
  const scoutAt = nextRegionTick(simulation.currentTime, SCOUT_INTERVAL_GAME_MINUTES);
  const nextTick = Math.min(boundary, scoutAt);
  const elapsed = Math.min(
    minutes,
    groups.minutes,
    party.minutes,
    contact,
    chase.minutes,
    (nextTick - simulation.currentTime) / 60_000,
  );

  // Одновременные события могут отличаться на погрешность расчёта траекторий.
  const due = elapsed + 1e-9;
  const restPause = advanceParty(simulation, party.velocity, elapsed, nextTick);
  const crossings = chase.minutes <= due ? chase.crossings : undefined;
  const free = groups.finish(elapsed, simulation, crossings);
  const scoutDue = simulation.currentTime === scoutAt;
  const interception = resolveInterception(simulation, pursuers, boundary, scoutDue);
  let pauseReason = restPause ?? resolveMovementPause(simulation, party.minutes <= due, free);

  // При перехвате совпавшую разведку проводит мир после проверки нападающего.
  if (!interception && scoutDue && scoutRegionPois(simulation, autoPause))
    pauseReason ??= { type: 'groupDiscovered' };
  return { minutes: elapsed, pauseReason, interception };
}
