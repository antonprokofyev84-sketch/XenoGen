/**
 * Команды партии на открытой карте. Контроллер сначала доводит часы до момента
 * ввода. Здесь меняется только состояние партии и выбранной цели в симуляции.
 */
import { REGION_GROUND_CANCEL_DISTANCE } from '@/data/region.rules';
import { nextSleepEnd } from '@/systems/characters/stamina';
import { isBattleParticipant } from '@/systems/region/groupBattle';
import { clampRegionPoint, regionDistance, withinPoiContact } from '@/systems/region/movement';
import { minutesToMs } from '@/systems/world/timeProgression';
import type {
  RegionCamp,
  RegionMovementTarget,
  RegionPartyActivity,
  RegionPauseReason,
  RegionSimulation,
} from '@/types/region.types';

export function isCamp(activity: RegionPartyActivity): activity is RegionCamp {
  return activity?.type === 'idle' || activity?.type === 'rest' || activity?.type === 'sleep';
}

export function isResting(activity: RegionPartyActivity) {
  return isCamp(activity) && activity.type !== 'idle';
}

/** Обычный подход и повторный клик в радиусе контакта дают одно и то же предложение входа. */
export function arriveAtTarget(
  simulation: RegionSimulation,
  target: RegionMovementTarget,
): RegionPauseReason {
  switch (target.type) {
    case 'point':
      simulation.partyPosition = { ...target.position };
      break;
    case 'poi':
      simulation.pois[target.poiId].discoveryState = 'revealed';
      break;
  }
  simulation.partyActivity = null;
  return { type: 'arrived', target };
}

/**
 * Недоступная цель оставляет в силе прежний приказ. Иначе маршрут либо уже
 * завершён у POI, либо его новое состояние видно по partyActivity.
 */
export function selectDestination(
  simulation: RegionSimulation,
  target: RegionMovementTarget,
): RegionPauseReason | 'unavailable' | null {
  switch (target.type) {
    case 'point': {
      const position = clampRegionPoint(target.position, simulation.size);
      const distance = regionDistance(simulation.partyPosition, position);
      simulation.partyActivity =
        distance <= REGION_GROUND_CANCEL_DISTANCE ? null : { type: 'point', position };
      break;
    }
    case 'poi': {
      const poi = simulation.pois[target.poiId];
      // Между отрисовкой фишки и обработкой клика группа могла вступить в бой.
      if (
        !poi ||
        poi.discoveryState === 'hidden' ||
        isBattleParticipant(simulation.activeBattles, target.poiId)
      )
        return 'unavailable';
      if (withinPoiContact(simulation.partyPosition, poi.position))
        return arriveAtTarget(simulation, target);
      simulation.partyActivity = target;
      break;
    }
  }
  return null;
}

/** При остановке в лагере маршрут снимается. После сборов партия остаётся на месте. */
export function setCamp(simulation: RegionSimulation, camp: 'idle' | null): void {
  simulation.partyActivity = camp === null ? null : { type: 'idle' };
}

export function startCampRest(simulation: RegionSimulation, duration: number | 'sleep'): void {
  const { currentTime } = simulation;
  simulation.partyActivity =
    duration === 'sleep'
      ? { type: 'sleep', until: nextSleepEnd(currentTime) }
      : { type: 'rest', until: currentTime + minutesToMs(duration) };
}
