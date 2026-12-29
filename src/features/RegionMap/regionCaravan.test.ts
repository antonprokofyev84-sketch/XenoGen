import { afterAll, afterEach, assert, describe, expect, it, vi } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import { FACTION_DEFINITIONS } from '@/data/initial/factions';
import { VALLEY_EAST_GATE, VALLEY_SOUTH_GATE } from '@/data/initial/fixtures/regions.fixture';
import {
  GAME_MINUTES_PER_REAL_SECOND,
  GROUP_SAFE_DISTANCE,
  REGION_STEP_GAME_MINUTES,
  ROUTE_STOP_RADIUS,
} from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { createMapTransform, worldToScreen } from '@/features/RegionMap/mapTransform';
import { synchronizeRegion } from '@/features/RegionMap/regionWorld';
import { startingRegion } from '@/features/RegionMap/testPopulatedRegion';
import { useGameState } from '@/state/useGameState';
import { createRegionActors, resolveActorRelation } from '@/systems/region/actors';
import { generateCaravanRoute } from '@/systems/region/caravanRoute';
import { advanceGroupAwareness } from '@/systems/region/groupAwareness';
import { battleContact, startGroupBattles } from '@/systems/region/groupContacts';
import { fleeBattle } from '@/systems/region/groupManeuver';
import { groupCourse, groupDestination, groupSpeed } from '@/systems/region/groupMovement';
import { regionPoiPresentation } from '@/systems/region/groupPresentation';
import { prepareRouteStop } from '@/systems/region/groupRoute';
import { regionDistance } from '@/systems/region/movement';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { stepRegion } from '@/systems/region/stepRegion';
import { advanceClosed, expectMobilePoi } from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { assertValidInitialData } from '@/systems/validation/validateInitialData';
import { markFixturePoiForRemoval } from '@/systems/world/testRegionEntry';
import type { RegionRouteStop, RegionSimulation } from '@/types/region.types';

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

function tradeStopId(stop: RegionRouteStop) {
  if (stop.target.type !== 'poi') throw new Error('Expected a trading post');
  return stop.target.poiId;
}

function minutesToFarm(sim: RegionSimulation) {
  const caravan = expectMobilePoi(sim, 'fixtureCaravan');
  prepareRouteStop(route(sim), sim.pois, sim.size);
  const position = route(sim).stops[0].target.position;
  assert.isDefined(position);
  expect(regionDistance(position, sim.pois.fixtureFarm.position)).toBeCloseTo(ROUTE_STOP_RADIUS);
  return regionDistance(caravan.position, position) / groupSpeed(caravan);
}

function followRoute(sim: RegionSimulation, end: number, afterStep: () => void) {
  let remaining: number = REGION_STEP_GAME_MINUTES;
  // События могут дробить шаг. Повторный вход в той же точке не должен зациклить расчёт.
  for (let i = 0; i < 420 && sim.currentTime < end; i++) {
    remaining -= stepRegion(sim, remaining).minutes;
    if (remaining <= 1e-9) remaining = REGION_STEP_GAME_MINUTES;
    afterStep();
  }
  expect(sim.currentTime).toBeGreaterThanOrEqual(end);
}

describe('Caravan trade journey', () => {
  it.each([
    [4, 'avoid', 24],
    [6, 'neutral', 24],
  ] as const)(
    'keeps a safe route past a stationary player (seed %i, action %s)',
    (seed, action, duration) => {
      startingRegion(seed);
      state().factions.actions.changeReputation('traders', -100);
      const sim = createRegionSimulation(state());
      const caravan = sim.pois.fixtureCaravan;
      const farm = sim.pois.fixtureFarm.position;
      // Задаём прямой путь через игрока, чтобы проверить именно реакцию на препятствие.
      route(sim).stops = [{ target: { type: 'point', position: farm }, durationMinutes: 180 }];
      const start = caravan.position;
      const scale = 180 / regionDistance(start, farm);
      sim.partyPosition = {
        x: start.x + (farm.x - start.x) * scale,
        y: start.y + (farm.y - start.y) * scale,
      };
      const end = sim.currentTime + duration * 60_000;
      assert.isDefined(caravan.group);
      const { observations } = caravan.group.awareness;
      let escaped = false;
      let closest = Infinity;
      followRoute(sim, end, () => {
        const record = observations.$player;
        if (!record) return;
        const distance = regionDistance(caravan.position, sim.partyPosition);
        if (action === 'avoid') {
          closest = Math.min(closest, distance);
          expect(record.threat).toBeUndefined();
        } else {
          if (record.chaseResponse === 'flee' && !record.threat) escaped = true;
          if (escaped) expect(distance).toBeGreaterThanOrEqual(GROUP_SAFE_DISTANCE - 1e-7);
        }
      });
      expect(observations.$player.action).toBe(action);
      if (action === 'avoid') expect(closest).toBeCloseTo(GROUP_SAFE_DISTANCE);
      else expect(escaped).toBe(true);
    },
  );

  it.each([
    [0, 4, 'ordinary', 5],
    [80, 4, 'ordinary', 1],
    [-100, 1, 'ordinary', 2],
    [-100, 2, 'flee', 1],
    [-100, 0.2, 'pursue', 13],
  ] as const)(
    'reacts to player reputation %i and power %f while keeping the route',
    (reputation, power, maneuver, seed) => {
      startingRegion();
      state().factions.actions.changeReputation('traders', reputation);
      const sim = createRegionSimulation(state());
      const caravan = sim.pois.fixtureCaravan;
      sim.partyPosition = { x: caravan.position.x + 40, y: caravan.position.y };
      sim.playerProfile.fighterPower = power;
      const itinerary = structuredClone(route(sim));
      configureGameRng({ mode: 'seeded', seed });
      advanceGroupAwareness(sim, 5, sim.currentTime + 5 * 60_000, {
        observers: { fixtureCaravan: caravan },
        player: sim,
      });
      expect(caravan.group?.awareness.observations.$player).toBeDefined();
      expect(caravan.group?.awareness.maneuver.type).toBe(maneuver);
      expect(route(sim)).toEqual(itinerary);
    },
  );

  it.each([
    [1, 'mercenaryGuards', 'Cautious Mercenaries'],
    [4, 'mercenarys', 'Aggressive Mercenaries'],
  ] as const)(
    'keeps the hired faction and uses the employer’s current reputation after reopening for seed %i',
    (seed, faction, label) => {
      const sim = startingRegion(seed);
      const hired = sim.pois.fixtureHiredGuard;
      expect(hired.group).toMatchObject({
        faction,
        employerFactionId: 'traders',
        groupReactionRules: FACTION_DEFINITIONS[faction].groupReactionRules,
      });
      expect(sim.pois.fixturePatrol.group?.groupReactionRules).toEqual(
        FACTION_DEFINITIONS.independents.groupReactionRules,
      );
      expect(sim.pois.fixtureCaravan.group).toMatchObject({
        faction: 'traders',
        groupReactionRules: FACTION_DEFINITIONS.traders.groupReactionRules,
        reputation: 0,
      });
      const hint = () =>
        regionPoiPresentation(sim).medallions.find((entry) => entry.id === 'fixtureHiredGuard')
          ?.hint;
      expect(hint()).toContain(label);
      hired.discoveryState = 'unknown';
      expect(hint()).toBeUndefined();
      synchronizeRegion(sim);
      state().factions.actions.changeReputation('traders', -75);
      const reopened = createRegionSimulation(state());
      expect(reopened.pois.fixtureHiredGuard.group).toMatchObject({
        faction,
        employerFactionId: 'traders',
        groupReactionRules: FACTION_DEFINITIONS[faction].groupReactionRules,
        reputation: -75,
      });
      expect(reopened.pois.fixturePatrol.group).toMatchObject({
        faction: 'independents',
        reputation: 0,
      });
      expect(reopened.pois.fixturePatrol.group?.employerFactionId).toBeUndefined();
      const {
        fixtureHiredGuard: guard,
        fixturePatrol: local,
        fixtureCaravan: caravan,
      } = createRegionActors(reopened.pois);
      expect(resolveActorRelation(guard, caravan, 0)).toBe(100);
      expect(resolveActorRelation(caravan, guard, 0)).toBe(100);
      expect(resolveActorRelation(local, caravan, 0)).toBe(0);
    },
  );

  it.each([
    [1, 'neutral', 'ordinary'],
    [4, 'attack', 'pursue'],
  ] as const)(
    'differs in initiative but always protects the caravan for seed %i',
    (seed, action, maneuver) => {
      startingRegion(seed);
      state().factions.actions.changeReputation('traders', -100);
      const sim = createRegionSimulation(state());
      const {
        fixtureCaravan: caravan,
        fixtureHiredGuard: hired,
        fixtureAggressiveGroup: raiders,
      } = sim.pois;
      sim.partyPosition = { ...hired.position };
      // Один и тот же бросок против слабого врага проходит только у активной охраны.
      configureGameRng({ mode: 'seeded', seed: 5 });
      sim.currentTime += 5 * 60_000;
      advanceGroupAwareness(sim, 5, sim.currentTime, {
        observers: { fixtureCaravan: caravan, fixtureHiredGuard: hired },
        player: sim,
      });
      expect(hired.group?.awareness.observations.$player.action).toBe(action);
      expect(hired.group?.awareness.maneuver.type).toBe(maneuver);

      raiders.position = { ...caravan.position };
      const [battle] = startGroupBattles(
        sim.pois,
        sim.activeBattles,
        [battleContact('fixtureAggressiveGroup', 'fixtureCaravan')],
        sim.currentTime,
      );
      stepRegion(sim, 0.1);
      expect(battle.sides[1].map(({ poiId }) => poiId)).toContain('fixtureHiredGuard');
    },
  );

  it('draws one or two distinct visits in road order and prefers another exit', () => {
    const visits = new Set<string>();
    for (let seed = 1; seed <= 32; seed++) {
      configureGameRng({ mode: 'seeded', seed });
      const generated = generateCaravanRoute(
        VALLEY_SOUTH_GATE,
        [VALLEY_SOUTH_GATE, VALLEY_EAST_GATE],
        ['farm', 'port'],
      );
      expect(generated.finish).toEqual({ type: 'point', position: VALLEY_EAST_GATE });
      visits.add(generated.stops.map(tradeStopId).join(','));
      for (const stop of generated.stops)
        expect([180, 240, 300, 360]).toContain(stop.durationMinutes);
    }
    expect(visits).toEqual(new Set(['farm', 'port', 'farm,port']));
    const single = generateCaravanRoute(VALLEY_EAST_GATE, [VALLEY_EAST_GATE], ['farm']);
    expect(single.finish).toEqual({ type: 'point', position: VALLEY_EAST_GATE });
    expect(single.stops).toHaveLength(1);
  });

  it('creates a visible convoy and keeps its chosen itinerary through reopening', () => {
    assertValidInitialData(createInitialDataBundle());
    const sim = startingRegion();
    expect(sim.pois.fixtureCaravan.position).toEqual(VALLEY_SOUTH_GATE);
    expect(route(sim).finish).toEqual({ type: 'point', position: VALLEY_EAST_GATE });
    const { medallions } = regionPoiPresentation(sim);
    expect(medallions.map(({ id }) => id)).toEqual(
      expect.arrayContaining([...convoy, 'fixtureFarm', 'fixtureHarbor']),
    );
    expect(medallions.find(({ id }) => id === 'fixtureCaravan')?.hint).toMatch(
      /^Heading to (Farm|Harbor Town)$/,
    );
    const destination = sim.pois[tradeStopId(route(sim).stops[0])];
    destination.discoveryState = 'unknown';
    expect(
      regionPoiPresentation(sim).medallions.find(({ id }) => id === 'fixtureCaravan')?.hint,
    ).toBe('On a trade route');
    destination.discoveryState = 'revealed';
    advanceClosed(sim, 15);
    const saved = structuredClone(route(sim));
    synchronizeRegion(sim);
    const reopened = createRegionSimulation(state());
    expect(route(reopened)).toEqual(saved);
    for (const id of convoy.slice(1)) {
      expect(reopened.pois[id].group?.longTermGoal).toEqual(sim.pois[id].group?.longTermGoal);
    }
  });

  it('sends escorts to the actual finish without reporting an exit inside the map', () => {
    const sim = startingRegion();
    const caravan = sim.pois.fixtureCaravan;
    const finish = { type: 'point' as const, position: { x: 700, y: 800 } };
    route(sim).stops = [];
    route(sim).finish = finish;
    caravan.position = { ...finish.position };
    stepRegion(sim, 0.1);
    expect(sim.departedPoiIds).toEqual(['fixtureCaravan']);
    const guard = expectMobilePoi(sim, 'fixturePatrol');
    expect(groupDestination(guard, sim)).toEqual(finish.position);
    expect(
      regionPoiPresentation(sim).medallions.find((entry) => entry.id === 'fixturePatrol')?.hint,
    ).toBe('En route');
    advanceClosed(sim, 180);
    expect(sim.pois.fixturePatrol).toBeUndefined();
    expect(guard.position).toEqual(finish.position);
  });

  it('restores a circular patrol on the second lap without restarting its current visit', () => {
    const sim = startingRegion();
    const patrol = expectMobilePoi(sim, 'fixtureAggressiveGroup');
    const start = { ...patrol.position };
    const post = { x: start.x + groupSpeed(patrol), y: start.y };
    const stops = [start, post].map((position) => ({
      target: { type: 'point' as const, position },
      durationMinutes: 1,
    }));
    patrol.group.longTermGoal = { type: 'route', stops: [...stops] };
    const arrivedAt = sim.currentTime + 6 * 60_000;
    advanceClosed(sim, 6.5);
    expect(patrol.position).toEqual(post);
    const saved = structuredClone(patrol.group.longTermGoal);
    expect(saved).toMatchObject({ stops: [stops[1], stops[0]], arrivedAt });
    synchronizeRegion(sim);
    const reopened = createRegionSimulation(state());
    const same = expectMobilePoi(reopened, 'fixtureAggressiveGroup');
    expect(same.group.longTermGoal).toEqual(saved);
    advanceClosed(reopened, 0.5);
    expect(groupDestination(same, reopened)).toEqual(start);
    expect(same.group.longTermGoal).not.toHaveProperty('arrivedAt');
  });

  it('lets both guards patrol independently on the road and while the caravan trades', () => {
    const sim = startingRegion();
    route(sim).stops = [{ target: { type: 'poi', poiId: 'fixtureFarm' }, durationMinutes: 180 }];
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
    const road = samplePatrol(Math.floor(minutesToFarm(sim)));
    expect(caravan.position).not.toEqual(VALLEY_SOUTH_GATE);
    advanceClosed(sim, 20);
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
      { target: { type: 'poi', poiId: 'fixtureFarm' }, durationMinutes: 180 },
      { target: { type: 'poi', poiId: 'fixtureHarbor' }, durationMinutes: 240 },
    ];
    const travelMinutes = minutesToFarm(sim);
    const controller = new RegionController(sim, synchronizeRegion);
    controller.togglePause();
    const elapsedMinutes = 100;
    controller.advance(elapsedMinutes / GAME_MINUTES_PER_REAL_SECOND);
    const farm = controller.getSimulation();
    const caravan = farm.pois.fixtureCaravan;
    expect(regionDistance(caravan.position, farm.pois.fixtureFarm.position)).toBeCloseTo(
      ROUTE_STOP_RADIUS,
    );
    const arrivedAt = route(farm).arrivedAt;
    assert.isDefined(arrivedAt);
    const remaining = 180 - (farm.currentTime - arrivedAt) / 60_000;
    expect(remaining).toBeCloseTo(180 - (elapsedMinutes - travelMinutes));
    expect(
      controller.hud.getState().medallions.find(({ id }) => id === 'fixtureCaravan')?.hint,
    ).toMatch(/trading/i);
    for (const id of convoy.slice(1))
      expect(regionDistance(farm.pois[id].position, caravan.position)).toBeLessThanOrEqual(74.001);
    const parked = structuredClone(caravan.position);
    controller.advance((remaining - 1) / GAME_MINUTES_PER_REAL_SECOND);
    expect(controller.getSimulation().pois.fixtureCaravan.position).toEqual(parked);
    controller.advance(40);
    const harbor = controller.getSimulation();
    expect(tradeStopId(route(harbor).stops[0])).toBe('fixtureHarbor');
    expect(
      regionDistance(harbor.pois.fixtureCaravan.position, harbor.pois.fixtureHarbor.position),
    ).toBeCloseTo(ROUTE_STOP_RADIUS);
    controller.advance(120);
    const end = controller.getSimulation();
    expect(end.activeBattles).toHaveLength(0);
    expect(end.defeatedPoiIds).toHaveLength(0);
    synchronizeRegion(end);
    for (const id of convoy) {
      expect(end.pois[id]).toBeUndefined();
      expect(state().poiSlice.pois[id]).toBeUndefined();
      expect(state().poiSlice.pois['0-0'].childPoiIds).not.toContain(id);
    }
    expect(end.pois.fixtureFarm).toBeDefined();
    expect(end.pois.fixtureHarbor).toBeDefined();
  });

  it('keeps the original departure after flight, even across a map reload', () => {
    const sim = startingRegion();
    route(sim).stops = [{ target: { type: 'poi', poiId: 'fixtureFarm' }, durationMinutes: 180 }];
    const departure = Math.round(sim.currentTime + (minutesToFarm(sim) + 180) * 60_000);
    advanceClosed(sim, 90);
    const caravan = expectMobilePoi(sim, 'fixtureCaravan');
    const parked = { ...caravan.position };
    expect(groupDestination(caravan, sim)).toBeUndefined();
    expect(groupCourse(caravan, sim).pace).toBe('rest');
    fleeBattle(
      caravan.group,
      'fixtureAggressiveGroup',
      { x: parked.x - 100, y: parked.y },
      sim.currentTime,
    );
    advanceClosed(sim, 2);
    expect(caravan.position).not.toEqual(parked);
    advanceClosed(sim, 30);
    expect(caravan.position).toEqual(parked);
    synchronizeRegion(sim);
    const reopened = createRegionSimulation(state());
    advanceClosed(reopened, (departure - reopened.currentTime - 1) / 60_000);
    expect(route(reopened).stops).toHaveLength(1);
    advanceClosed(reopened, 1 / 60_000);
    expect(route(reopened).stops).toHaveLength(0);
    advanceClosed(reopened, 1);
    expect(reopened.pois.fixtureCaravan.position).not.toEqual(parked);
  });

  it('turns towards the exit when the deadline falls on the way back', () => {
    const sim = startingRegion();
    route(sim).stops = [{ target: { type: 'poi', poiId: 'fixtureFarm' }, durationMinutes: 180 }];
    advanceClosed(sim, 90);
    const caravan = expectMobilePoi(sim, 'fixtureCaravan');
    const arrivedAt = route(sim).arrivedAt;
    assert.isDefined(arrivedAt);
    const deadline = arrivedAt + 180 * 60_000;
    const stand = { ...caravan.position };
    // После бегства до стоянки четыре минуты пути, а до отправления только две.
    advanceClosed(sim, (deadline - sim.currentTime) / 60_000 - 2);
    const speed = groupSpeed(caravan);
    caravan.position = { x: stand.x - 4 * speed, y: stand.y };
    advanceClosed(sim, 2);
    expect(regionDistance(stand, caravan.position)).toBeCloseTo(2 * speed);
    expect(groupDestination(caravan, sim)).toEqual(VALLEY_EAST_GATE);
  });

  it('lets the deadline expire during a conversation without moving the caravan', () => {
    const sim = startingRegion();
    route(sim).stops = [{ target: { type: 'poi', poiId: 'fixtureFarm' }, durationMinutes: 180 }];
    advanceClosed(sim, 90);
    const parked = { ...sim.pois.fixtureCaravan.position };
    advanceClosed(sim, 180, 'fixtureCaravan');
    expect(sim.pois.fixtureCaravan.position).toEqual(parked);
    expect(route(sim).stops).toHaveLength(0);
    advanceClosed(sim, 1);
    expect(sim.pois.fixtureCaravan.position).not.toEqual(parked);
  });

  it('retargets after losing the first planned stop and keeps the selected point across visits', () => {
    const sim = startingRegion();
    route(sim).stops = [
      { target: { type: 'poi', poiId: 'fixtureFarm' }, durationMinutes: 180 },
      { target: { type: 'poi', poiId: 'fixtureHarbor' }, durationMinutes: 240 },
    ];
    stepRegion(sim, 0.1);
    const first = groupDestination(expectMobilePoi(sim, 'fixtureCaravan'), sim);
    expect(first).toBeDefined();
    synchronizeRegion(sim);
    markFixturePoiForRemoval('fixtureFarm');
    const next = createRegionSimulation(state());
    const caravan = expectMobilePoi(next, 'fixtureCaravan');
    expect(route(next).stops.map(tradeStopId)).toEqual(['fixtureHarbor']);
    stepRegion(next, 0.1);
    const harbor = groupDestination(caravan, next);
    expect(harbor).toBeDefined();
    expect(harbor).not.toEqual(first);
    expect(route(next)).not.toHaveProperty('waypoint');
    configureGameRng({ mode: 'seeded', seed: 39 });
    for (let i = 0; i < 3; i++) {
      expect(groupDestination(caravan, next)).toEqual(harbor);
      expect(groupCourse(caravan, next).pace).toBe('normal');
    }
    expect(gameRng()).toBe(createSeededRng(39)());
    synchronizeRegion(next);
    const reopened = createRegionSimulation(state());
    expect(groupDestination(expectMobilePoi(reopened, 'fixtureCaravan'), reopened)).toEqual(harbor);
    markFixturePoiForRemoval('fixtureHarbor');
    const leaving = createRegionSimulation(state());
    expect(groupDestination(expectMobilePoi(leaving, 'fixtureCaravan'), leaving)).toEqual(
      VALLEY_EAST_GATE,
    );
  });

  it('skips removed stops and cancels a player destination when the caravan leaves', () => {
    const sim = startingRegion();
    const stops = route(sim).stops;
    for (const stop of stops) markFixturePoiForRemoval(tradeStopId(stop));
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
    next.pois.fixtureCaravan.position = { ...VALLEY_EAST_GATE };
    next.partyActivity = { type: 'poi', poiId: 'fixtureCaravan' };
    const result = stepRegion(next, 0.1);
    expect(result.pauseReason).toEqual({ type: 'targetLost' });
    expect(next.partyActivity).toBeNull();
    expect(next.pois.fixturePatrol.group?.longTermGoal.type).toBe('route');
    expect(patrol.longTermGoal.type).toBe('wander');
  });

  it('counts travel and stop time beyond the exact day and lets a held guard follow later', () => {
    const sim = startingRegion();
    route(sim).stops = [{ target: { type: 'poi', poiId: 'fixtureFarm' }, durationMinutes: 1500 }];
    const travelMinutes = minutesToFarm(sim);
    advanceClosed(sim, 1500, 'fixturePatrol');
    expect(route(sim).arrivedAt).toBe(
      Math.round(sim.currentTime + (travelMinutes - 1500) * 60_000),
    );
    advanceClosed(sim, 240, 'fixturePatrol');
    expect(sim.pois.fixtureCaravan).toBeUndefined();
    expect(sim.pois.fixtureHiredGuard).toBeUndefined();
    expect(sim.pois.fixturePatrol.group?.longTermGoal.type).toBe('route');
    advanceClosed(sim, 180);
    expect(sim.pois.fixturePatrol).toBeUndefined();
  });

  it('can finish the entire trip during the approximate phase of a long absence', () => {
    const sim = startingRegion();
    route(sim).stops = [{ target: { type: 'poi', poiId: 'fixtureFarm' }, durationMinutes: 1500 }];
    advanceClosed(sim, 2 * 1440);
    expect(sim.departedPoiIds.sort()).toEqual([...convoy].sort());
    expect(sim.defeatedPoiIds).toEqual([]);
    synchronizeRegion(sim);
    for (const id of convoy) expect(state().poiSlice.pois[id]).toBeUndefined();
  });
});
