/** Подвижные группы и пошаговое движение для проверок перехвата и подхода к бою. */
import { MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE } from '@/data/region.rules';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { stepRegion } from '@/systems/region/stepRegion';
import { createTestGroup, testRegionSimulation } from '@/systems/region/testGroup';
import type { GroupReaction } from '@/types/groupReaction.types';
import type { MobileRegionPoi, RegionPoi, RegionSimulation } from '@/types/region.types';

export const defaultGroupSpeed = 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE;
export const size = { width: 1600, height: 1600 };
export function group(x: number, power = 1, speed = 24): MobileRegionPoi {
  return {
    position: { x, y: 800 },
    discoveryState: 'hidden',
    templateId: 'fixtureAggressiveGroup',
    lifetimeDaysLeft: null,
    discoveryDifficulty: 100,
    ...createTestGroup({
      fighterPower: power,
      baseWalkSpeed: speed,
    }),
  };
}
export function observe(
  pois: Record<string, RegionPoi>,
  from: string,
  to: string,
  reaction: GroupReaction = 'aggressive',
) {
  // group() initializes awareness for each test participant.
  const group = pois[from].group!;
  group.awareness.observations[to] = {
    priorityScore: 0,
    lastSeenAt: 0,
    lastKnownComposition: { headcount: 1, fighterPower: 1 },
    lastKnownPosition: { ...pois[to].position },
    ...scriptedDecision(reaction),
    until: 60 * 60000,
  };
  if (reaction === 'aggressive') {
    // Эти сценарии геометрии контакта используют обычный ход после порога погони.
    group.stamina = group.maxStamina * 0.2;
    group.awareness.maneuver = { type: 'pursue', task: 'moveToLastKnown', targetId: to };
  }
  if (reaction === 'cowardly') group.awareness.maneuver = { type: 'flee', task: 'evade' };
}
export function snapshot(pois: Record<string, RegionPoi>): RegionSimulation {
  return testRegionSimulation({
    size,
    pois,
    partyPosition: { x: 50, y: 50 },
  });
}
export function advance(sim: RegionSimulation, minutes: number) {
  let remaining = minutes;
  while (remaining > 1e-9) {
    let budget = Math.min(0.1, remaining);
    remaining -= budget;
    while (budget > 1e-9) budget -= stepRegion(sim, budget).minutes;
  }
}
