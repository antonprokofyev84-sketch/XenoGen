import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import { VALLEY_WEST_GATE } from '@/data/initial/fixtures/regions.fixture';
import { REACTION_PROFILES } from '@/data/initial/reactionProfiles';
import { RegionController } from '@/features/RegionMap/RegionController';
import { createMapTransform, worldToScreen } from '@/features/RegionMap/mapTransform';
import { synchronizeRegion } from '@/features/RegionMap/regionWorld';
import { startingRegion } from '@/features/RegionMap/testPopulatedRegion';
import { useGameState } from '@/state/useGameState';
import { generateCaravanRoute } from '@/systems/region/caravanRoute';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { fleeBattle } from '@/systems/region/groupManeuver';
import { regionPoiPresentation } from '@/systems/region/groupPresentation';
import { regionDistance } from '@/systems/region/movement';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { stepRegion } from '@/systems/region/stepRegion';
import { configureGameRng } from '@/systems/rolls/rng';
import { assertValidInitialData } from '@/systems/validation/validateInitialData';
import type { RegionSimulation } from '@/types/region.types';

vi.hoisted(() => vi.stubEnv('MODE', 'development'));
afterAll(() => vi.unstubAllEnvs());
afterEach(() => configureGameRng({ mode: 'random' }));

const state = () => useGameState.getState();
const convoy = ['fixtureCaravan', 'fixtureHiredGuard', 'fixturePatrol'];
function route(sim: RegionSimulation) {
  const goal = sim.pois.fixtureCaravan.group?.longTermGoal;
  if (goal?.type !== 'route') throw new Error('Expected the trade caravan');
  return goal;
}

function advanceClosed(sim: RegionSimulation, minutes: number, held?: string) {
  sim.currentTime += minutes * 60_000;
  sim.groupBattles.push(...catchUpGroups(sim, minutes, held));
}

describe('Caravan trade journey', () => {
  it.each([1, 812])(
    'keeps the faction profiles and the employer after a reload for seed %i',
    (seed) => {
      const sim = startingRegion(seed);
      const hired = sim.pois.fixtureHiredGuard;
      expect(hired.group).toMatchObject({
        faction: 'mercenarys',
        employerFactionId: 'independents',
        assistance: 75,
        profile: REACTION_PROFILES.mercenaries,
      });
      expect(sim.pois.fixturePatrol.group?.profile).toEqual(REACTION_PROFILES.peaceful);
      expect(sim.pois.fixtureCaravan.group?.profile).toEqual(REACTION_PROFILES.cautious);
      const hint = () =>
        regionPoiPresentation(sim.pois, []).medallions.find(
          (entry) => entry.id === 'fixtureHiredGuard',
        )?.hint;
      expect(hint()).toContain('Mercenaries');
      hired.discovery = 'unknown';
      expect(hint()).toBeUndefined();
      synchronizeRegion(sim);
      const reopened = createRegionSimulation(state());
      expect(reopened.pois.fixtureHiredGuard.group).toMatchObject({
        employerFactionId: 'independents',
        profile: REACTION_PROFILES.mercenaries,
      });
    },
  );

  it('draws one or two distinct visits in road order and prefers another exit', () => {
    const east = { x: 1552, y: 952 };
    const visits = new Set<string>();
    for (let seed = 1; seed <= 32; seed++) {
      configureGameRng({ mode: 'seeded', seed });
      const generated = generateCaravanRoute(
        VALLEY_WEST_GATE,
        [VALLEY_WEST_GATE, east],
        ['farm', 'port'],
      );
      expect(generated.exit).toEqual(east);
      visits.add(generated.stops.map((stop) => stop.poiId).join(','));
      for (const stop of generated.stops) expect([180, 240, 300, 360]).toContain(stop.minutesLeft);
    }
    expect(visits).toEqual(new Set(['farm', 'port', 'farm,port']));
    const single = generateCaravanRoute(east, [east], ['farm']);
    expect(single.exit).toEqual(east);
    expect(single.stops).toHaveLength(1);
  });

  it('creates a visible convoy and keeps its chosen itinerary through reopening', () => {
    assertValidInitialData(createInitialDataBundle());
    const sim = startingRegion();
    expect(sim.pois.fixtureCaravan.position).toEqual(VALLEY_WEST_GATE);
    const { medallions } = regionPoiPresentation(sim.pois, []);
    expect(medallions.map(({ id }) => id)).toEqual(
      expect.arrayContaining([...convoy, 'fixtureFarm', 'fixtureHarbor']),
    );
    expect(medallions.find(({ id }) => id === 'fixtureCaravan')?.activity).toMatch(
      /^Heading to (Farm|Harbor Town)$/,
    );
    const destination = sim.pois[route(sim).stops[0].poiId];
    destination.discovery = 'unknown';
    expect(
      regionPoiPresentation(sim.pois, []).medallions.find(({ id }) => id === 'fixtureCaravan')
        ?.activity,
    ).toBe('On a trade route');
    destination.discovery = 'revealed';
    advanceClosed(sim, 15);
    const saved = structuredClone(route(sim));
    synchronizeRegion(sim);
    const reopened = createRegionSimulation(state());
    expect(route(reopened)).toEqual(saved);
    for (const id of convoy.slice(1)) {
      expect(reopened.pois[id].group?.longTermGoal).toEqual(sim.pois[id].group?.longTermGoal);
    }
  });

  it('lets both guards patrol independently on the road and while the caravan trades', () => {
    const sim = startingRegion();
    route(sim).stops = [{ poiId: 'fixtureFarm', minutesLeft: 180 }];
    const projection = createMapTransform(sim.size, { width: 1600, height: 800 });
    const caravan = sim.pois.fixtureCaravan;
    function samplePatrol(minutes: number) {
      return Array.from({ length: minutes }, () => {
        advanceClosed(sim, 1);
        const markers = convoy.map((id) => worldToScreen(sim.pois[id].position, projection));
        return convoy.slice(1).map((id, index) => {
          const point = sim.pois[id].position;
          const marker = markers[index + 1];
          return {
            x: point.x - caravan.position.x,
            y: point.y - caravan.position.y,
            clear: markers.every((other) => marker === other || regionDistance(marker, other) > 44),
          };
        });
      });
    }
    const road = samplePatrol(60);
    expect(caravan.position).not.toEqual(VALLEY_WEST_GATE);
    advanceClosed(sim, 40);
    const parked = { ...caravan.position };
    const stop = samplePatrol(140);
    expect(caravan.position).toEqual(parked);
    for (const [samples, limit] of [
      [road, 200],
      [stop, 74],
    ] as const) {
      for (const index of [0, 1]) {
        const points = samples.map((sample) => sample[index]);
        // Патрули независимы. Каждый выходит из перекрытия, время обходов может различаться.
        expect(points.some(({ clear }) => clear)).toBe(true);
        expect(points.every(({ x, y }) => Math.hypot(x, y) <= limit + 1e-8)).toBe(true);
        expect(points.some((point) => regionDistance(point, points[0]) > 74)).toBe(true);
      }
    }
  });

  it('stays by both sites for the planned time with its guards, then leaves through the gate', () => {
    const sim = startingRegion();
    route(sim).stops = [
      { poiId: 'fixtureFarm', minutesLeft: 180 },
      { poiId: 'fixtureHarbor', minutesLeft: 240 },
    ];
    const controller = new RegionController(sim, synchronizeRegion);
    controller.togglePause();
    controller.advance(40);
    const farm = controller.getSimulation();
    const caravan = farm.pois.fixtureCaravan;
    expect(regionDistance(caravan.position, farm.pois.fixtureFarm.position)).toBeCloseTo(68);
    const remaining = route(farm).stops[0].minutesLeft;
    expect(remaining).toBeGreaterThan(140);
    expect(remaining).toBeLessThan(160);
    expect(
      controller.hud.getState().medallions.find(({ id }) => id === 'fixtureCaravan')?.hint,
    ).toMatch(/trading/i);
    for (const id of convoy.slice(1))
      expect(regionDistance(farm.pois[id].position, caravan.position)).toBeLessThanOrEqual(74.001);
    const parked = structuredClone(caravan.position);
    controller.advance((remaining - 1) / 2.5);
    expect(controller.getSimulation().pois.fixtureCaravan.position).toEqual(parked);
    controller.advance(40);
    const harbor = controller.getSimulation();
    expect(route(harbor).stops[0].poiId).toBe('fixtureHarbor');
    expect(
      regionDistance(harbor.pois.fixtureCaravan.position, harbor.pois.fixtureHarbor.position),
    ).toBeCloseTo(68);
    controller.advance(120);
    const end = controller.getSimulation();
    expect(end.activeBattles).toHaveLength(0);
    expect(end.groupBattles).toHaveLength(0);
    synchronizeRegion(end);
    for (const id of convoy) {
      expect(end.pois[id]).toBeUndefined();
      expect(state().poiSlice.pois[id]).toBeUndefined();
      expect(state().poiSlice.pois['0-0'].childPoiIds).not.toContain(id);
    }
    expect(end.pois.fixtureFarm).toBeDefined();
    expect(end.pois.fixtureHarbor).toBeDefined();
  });

  it('returns to the same stand after flight and spends only the remaining time there', () => {
    const sim = startingRegion();
    route(sim).stops = [{ poiId: 'fixtureFarm', minutesLeft: 180 }];
    advanceClosed(sim, 90);
    const caravan = sim.pois.fixtureCaravan;
    const parked = { ...caravan.position };
    const remaining = route(sim).stops[0].minutesLeft;
    // Угроза относится к мобильной группе каравана из стартовой расстановки.
    fleeBattle(
      caravan.group!,
      'fixtureAggressiveGroup',
      { x: parked.x - 100, y: parked.y },
      sim.currentTime,
    );
    advanceClosed(sim, 2);
    expect(caravan.position).not.toEqual(parked);
    expect(route(sim).stops[0].minutesLeft).toBe(remaining);
    advanceClosed(sim, 30);
    expect(caravan.position).toEqual(parked);
    expect(route(sim).stops[0].minutesLeft).toBeLessThan(remaining);
    expect(route(sim).stops[0].minutesLeft).toBeGreaterThan(remaining - 30);
  });

  it('skips removed stops and cancels a player destination when the caravan leaves', () => {
    const sim = startingRegion();
    const stops = route(sim).stops;
    for (const { poiId } of stops) state().poiSlice.actions.markPoiForRemoval(poiId);
    const next = createRegionSimulation(state());
    expect(route(next).stops).toEqual([]);
    // У того же якоря есть обычный патруль без приказа сопровождать до выхода.
    const patrol = next.pois.fixtureAggressiveGroup.group;
    if (!patrol) throw new Error('Expected the northern patrol');
    patrol.longTermGoal = {
      type: 'patrol',
      anchor: { type: 'poi', poiId: 'fixtureCaravan' },
      radius: 74,
    };
    next.pois.fixtureCaravan.position = { ...route(next).exit };
    next.movementTarget = { type: 'poi', poiId: 'fixtureCaravan' };
    const result = stepRegion(next, 0.1);
    expect(result.event).toEqual({ type: 'targetLost', poiId: 'fixtureCaravan' });
    expect(next.movementTarget).toBeNull();
    expect(next.pois.fixturePatrol.group?.longTermGoal.type).toBe('route');
    expect(patrol.longTermGoal.type).toBe('wander');
  });

  it('counts travel and stop time beyond the exact day and lets a held guard follow later', () => {
    const sim = startingRegion();
    route(sim).stops = [{ poiId: 'fixtureFarm', minutesLeft: 1500 }];
    advanceClosed(sim, 1500, 'fixturePatrol');
    expect(route(sim).stops[0].minutesLeft).toBeCloseTo(67.5, 0);
    advanceClosed(sim, 240, 'fixturePatrol');
    expect(sim.pois.fixtureCaravan).toBeUndefined();
    expect(sim.pois.fixtureHiredGuard).toBeUndefined();
    expect(sim.pois.fixturePatrol.group?.longTermGoal.type).toBe('route');
    advanceClosed(sim, 180);
    expect(sim.pois.fixturePatrol).toBeUndefined();
  });

  it('can finish the entire trip during the approximate phase of a long absence', () => {
    const sim = startingRegion();
    route(sim).stops = [{ poiId: 'fixtureFarm', minutesLeft: 1500 }];
    advanceClosed(sim, 2 * 1440);
    expect(sim.departedPoiIds?.sort()).toEqual([...convoy].sort());
    expect(sim.groupBattles).toEqual([]);
    synchronizeRegion(sim);
    for (const id of convoy) expect(state().poiSlice.pois[id]).toBeUndefined();
  });
});
