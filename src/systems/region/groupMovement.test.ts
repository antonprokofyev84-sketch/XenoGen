import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  GAME_MINUTES_PER_REAL_SECOND,
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
  MIN_GROUP_WALK_SPEED,
  PLAYER_REGION_SPEED,
  REGION_POI_CONTACT_DISTANCE,
} from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { firstContactTime, groupDestination } from '@/systems/region/groupMovement';
import { createGroupGoal } from '@/systems/region/groupPatrol';
import { regionDistance } from '@/systems/region/movement';
import { stepRegion } from '@/systems/region/stepRegion';
import { createTestGroup, testRegionSnapshot } from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { PoiMovementDefinition, RegionPoi, RegionSimulation } from '@/types/region.types';

const caravanSpeed = 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE;

function group(
  overrides: Partial<RegionPoi> & {
    movement?: Exclude<PoiMovementDefinition, { behavior: 'route' }> & { speed: number };
    waypoint?: RegionPoi['position'];
  } = {},
): RegionPoi {
  const movement =
    'movement' in overrides ? overrides.movement : { speed: 24, behavior: 'wander' as const };
  const poi = {
    position: overrides.position ?? { x: 800, y: 800 },
    discoveryState: overrides.discoveryState ?? 'revealed',
    templateId: 'fixtureAggressiveGroup',
    lifetimeDaysLeft: null,
    discoveryDifficulty: overrides.discoveryDifficulty ?? 100,
  } satisfies RegionPoi;
  if (!movement) return poi;
  return {
    ...poi,
    ...createTestGroup({
      baseWalkSpeed: movement.speed,
      longTermGoal:
        movement.behavior === 'wander'
          ? { type: 'wander', waypoint: overrides.waypoint }
          : createGroupGoal(movement),
    }),
  };
}
function simulation(pois: RegionSimulation['pois'] = { caravan: group() }): RegionSimulation {
  return {
    travelMode: 'normal',
    partyBaseSpeed: PLAYER_REGION_SPEED,
    activeBattles: [],
    cellId: '0-0',
    nextDynamicPoiSequence: 1,
    groupBattles: [],
    playerProfile: { faction: 'player', power: 1, prosperity: 0 },
    size: { width: 1600, height: 1600 },
    currentTime: new Date('2069-05-10T08:00:00').getTime(),
    partyPosition: { x: 100, y: 100 },
    movementTarget: null,
    scout: { strength: 50, innerRadius: 180, outerRadius: 240 },
    members: [],
    camp: null,
    pois,
  };
}
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Mobile POI movement and contact', () => {
  it('moves hidden groups and preserves their next waypoint across snapshots', () => {
    const initial = simulation({
      caravan: group({ discoveryState: 'hidden', waypoint: { x: 1200, y: 800 } }),
    });
    const synchronize = vi.fn((value: RegionSimulation) => ({
      simulation: structuredClone(value),
    }));
    const instance = new RegionController(initial, synchronize);
    instance.togglePause();
    instance.advance(1);
    instance.navigate('strategicMap');
    expect(instance.getSimulation().pois.caravan.position.x).toBeCloseTo(823.04);
    expect(instance.getSimulation().pois.caravan.discoveryState).toBe('hidden');
    expect(groupDestination(instance.getSimulation().pois.caravan)).toEqual({ x: 1200, y: 800 });
    const reopened = new RegionController(structuredClone(instance.getSimulation()), synchronize);
    reopened.advance(100);
    expect(reopened.getSimulation().pois.caravan.position.x).toBeCloseTo(823.04);
    reopened.togglePause();
    reopened.advance(1);
    expect(reopened.getSimulation().pois.caravan.position.x).toBeCloseTo(846.08);
  });

  it('splits at a waypoint and then uses the shared RNG for a new target', () => {
    const snapshot = simulation({ caravan: group({ waypoint: { x: 801, y: 800 } }) });
    configureGameRng({ mode: 'seeded', seed: 33 });
    const reference = createSeededRng(33);
    const expected = { x: reference() * 1600, y: reference() * 1600 };
    const first = stepRegion(snapshot, 1);
    expect(first.minutes).toBeCloseTo(1 / caravanSpeed);
    expect(snapshot.pois.caravan.position).toEqual({ x: 801, y: 800 });
    expect(groupDestination(snapshot.pois.caravan)).toBeUndefined();
    stepRegion(snapshot, 0.1);
    expect(groupDestination(snapshot.pois.caravan)).toEqual(expected);
    expect(gameRng()).toBe(reference());
  });

  it('keeps stationary mobile and static POIs still without consuming RNG', () => {
    const snapshot = simulation({
      camp: group({ movement: { speed: 0, behavior: 'stationary' } }),
      hub: group({ movement: undefined }),
    });
    configureGameRng({ mode: 'seeded', seed: 22 });
    const before = structuredClone(snapshot.pois);
    stepRegion(snapshot, 1);
    expect(snapshot.pois).toEqual(before);
    expect(gameRng()).toBe(createSeededRng(22)());
  });

  it('detects an oncoming selected group between step endpoints and advances everyone only to contact', () => {
    const snapshot = simulation({
      caravan: group({
        position: { x: 300, y: 100 },
        movement: { speed: 1000, behavior: 'wander' },
        waypoint: { x: 0, y: 100 },
        discoveryState: 'unknown',
      }),
      other: group({ waypoint: { x: 1600, y: 800 } }),
    });
    snapshot.movementTarget = { type: 'poi', poiId: 'caravan' };
    const result = stepRegion(snapshot, 1);
    const elapsed =
      (200 - REGION_POI_CONTACT_DISTANCE) /
      (1000 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE + PLAYER_REGION_SPEED);
    expect(result.minutes).toBeCloseTo(elapsed);
    expect(result.pauseReason).toEqual({
      type: 'arrived',
      target: { type: 'poi', poiId: 'caravan' },
    });
    expect(regionDistance(snapshot.partyPosition, snapshot.pois.caravan.position)).toBeCloseTo(
      REGION_POI_CONTACT_DISTANCE,
    );
    expect(snapshot.pois.other.position.x).toBeCloseTo(800 + elapsed * caravanSpeed);
    expect(snapshot.pois.caravan.discoveryState).toBe('revealed');
    expect(snapshot.movementTarget).toBeNull();
  });

  it('keeps an unselected unknown group unknown during a close pass', () => {
    const snapshot = simulation({
      caravan: group({
        position: { x: 150, y: 100 },
        waypoint: { x: 0, y: 100 },
        discoveryState: 'unknown',
      }),
    });
    snapshot.movementTarget = { type: 'point', position: { x: 900, y: 100 } };
    expect(stepRegion(snapshot, 1).pauseReason).toBeNull();
    expect(snapshot.pois.caravan.discoveryState).toBe('unknown');
  });

  it('follows the moving POI beyond the scout radius until reaching its actual position', () => {
    const snapshot = simulation({
      caravan: group({
        position: { x: 400, y: 100 },
        waypoint: { x: 1500, y: 100 },
        discoveryState: 'unknown',
      }),
    });
    const instance = new RegionController(snapshot, (value) => ({
      simulation: structuredClone(value),
    }));
    instance.moveToPoi('caravan');
    instance.advance(100);
    expect(instance.hud.getState()).toMatchObject({ paused: true, arrivedPoiId: 'caravan' });
    const current = instance.getSimulation();
    expect(current.pois.caravan.position.x).toBeGreaterThan(700);
    expect(regionDistance(current.partyPosition, current.pois.caravan.position)).toBeCloseTo(
      REGION_POI_CONTACT_DISTANCE,
    );
  });

  it.each([30, 60, 120, 144])('keeps seeded movement identical at %i FPS', (fps) => {
    const run = (frames: number, dt: number) => {
      configureGameRng({ mode: 'seeded', seed: 66 });
      const instance = new RegionController(
        simulation({ a: group(), b: group({ position: { x: 801, y: 800 } }) }),
        (value) => ({ simulation: structuredClone(value) }),
      );
      instance.togglePause();
      for (let frame = 0; frame < frames; frame++) instance.advance(dt);
      return instance.getSimulation();
    };
    expect(run(fps * 10, 1 / fps)).toEqual(run(1, 10));
  });

  it.each([1, 2, 4] as const)(
    'keeps the party and caravan moving smoothly through a click at ×%i',
    (speed) => {
      const snapshot = simulation({ caravan: group({ waypoint: { x: 1600, y: 800 } }) });
      const instance = new RegionController(snapshot, vi.fn());
      instance.setSpeed(speed, 0);
      instance.moveToPoint({ x: 1200, y: 100 }, 0);

      // Click halfway through a fixed step. The simulation turns at the exact input time.
      const turnX = 100 + snapshot.partyBaseSpeed * 0.35;
      instance.moveToPoint({ x: turnX, y: 1100 }, 350 / (speed * GAME_MINUTES_PER_REAL_SECOND));
      expect(snapshot.partyPosition.x).toBeCloseTo(turnX);
      const atClick = instance.getRenderFrame();
      expect(atClick.partyPosition.x).toBeCloseTo(turnX - snapshot.partyBaseSpeed * 0.1);
      expect(atClick.poiPositions.caravan.x).toBeCloseTo(800 + caravanSpeed * 0.25);

      // No jump or frozen frames during the step that straddles the turn.
      for (let frame = 1; frame <= 15; frame++) {
        instance.advance(0.01 / (speed * GAME_MINUTES_PER_REAL_SECOND));
        const { partyPosition, poiPositions } = instance.getRenderFrame();
        const elapsed = frame * 0.01;
        expect(poiPositions.caravan.x).toBeCloseTo(
          atClick.poiPositions.caravan.x + caravanSpeed * elapsed,
        );
        expect(partyPosition.x).toBeCloseTo(
          turnX + Math.min(elapsed - 0.1, 0) * snapshot.partyBaseSpeed,
        );
        expect(partyPosition.y).toBeCloseTo(
          100 + Math.max(elapsed - 0.1, 0) * snapshot.partyBaseSpeed,
        );
      }
    },
  );

  it('interpolates mobile medallions and freezes their visible position on manual pause', () => {
    const snapshot = simulation({ caravan: group({ waypoint: { x: 1600, y: 800 } }) });
    const instance = new RegionController(snapshot, (value) => ({
      simulation: structuredClone(value),
    }));
    instance.togglePause();
    instance.advance(0.15 / GAME_MINUTES_PER_REAL_SECOND);
    const visible = instance.getRenderFrame().poiPositions.caravan;
    expect(visible.x).toBeCloseTo(800 + caravanSpeed * 0.05);
    instance.pause();
    instance.advance(100);
    expect(instance.getRenderFrame().poiPositions.caravan).toEqual(visible);
  });
});

describe('Relative contact geometry', () => {
  it.each([
    [{ x: 100, y: 0 }, { x: -200, y: 0 }, 32, 0.34],
    [{ x: 100, y: 32 }, { x: -200, y: 0 }, 32, 0.5],
    [{ x: 0, y: 0 }, { x: 10, y: 0 }, 32, 0],
  ] as const)(
    'finds the first entry including tangent contact',
    (position, velocity, radius, expected) => {
      expect(firstContactTime(position, velocity, radius)).toBeCloseTo(expected);
    },
  );
  it('ignores a miss, receding groups and separated groups with equal velocities', () => {
    expect(firstContactTime({ x: 100, y: 33 }, { x: -200, y: 0 }, 32)).toBe(Infinity);
    expect(firstContactTime({ x: 100, y: 0 }, { x: 200, y: 0 }, 32)).toBe(Infinity);
    expect(firstContactTime({ x: 100, y: 0 }, { x: 0, y: 0 }, 32)).toBe(Infinity);
  });
});

describe('Group discovery auto pause', () => {
  it('pauses only on the first hidden → unknown transition and preserves the route when resumed', () => {
    // После начала движения диапазон около центра — 49..50; нижний исход даёт unknown.
    let seed = 0;
    while (createSeededRng(seed)() >= 0.5) seed++;
    configureGameRng({ mode: 'seeded', seed });
    const snapshot = simulation({
      caravan: group({
        position: { x: 100, y: 100 },
        discoveryState: 'hidden',
        discoveryDifficulty: 50,
        movement: { speed: 0, behavior: 'stationary' },
      }),
    });
    snapshot.currentTime -= 60;
    const instance = new RegionController(snapshot, (value) => ({
      simulation: structuredClone(value),
    }));
    instance.moveToPoint({ x: 900, y: 100 });
    instance.advance(1);
    expect(instance.getSimulation().pois.caravan.discoveryState).toBe('unknown');
    expect(instance.hud.getState()).toMatchObject({
      paused: true,
      target: { type: 'point', position: { x: 900, y: 100 } },
    });
    const first = { ...instance.getSimulation().partyPosition };
    instance.togglePause();
    instance.advance(0.1);
    expect(instance.hud.getState().paused).toBe(false);
    expect(instance.getSimulation().partyPosition.x).toBeGreaterThan(first.x);
  });
  it.each([
    ['hidden', true, false, 'groupDiscovered'],
    ['hidden', false, true, undefined],
    ['unknown', true, false, undefined],
    ['unknown', false, true, 'groupDiscovered'],
  ] as const)(
    'handles %s with independent detection=%s identification=%s flags',
    (discoveryState, firstDetection, identification, pauseReason) => {
      const snapshot = simulation({
        caravan: group({
          position: { x: 100, y: 100 },
          discoveryState,
          discoveryDifficulty: 0,
          movement: { speed: 0, behavior: 'stationary' },
        }),
      });
      snapshot.currentTime -= 6000;
      snapshot.movementTarget = { type: 'point', position: { x: 900, y: 100 } };
      const result = stepRegion(snapshot, 1, { autoPause: { firstDetection, identification } });
      expect(result.pauseReason?.type).toBe(pauseReason);
      expect(snapshot.pois.caravan.discoveryState).toBe('revealed');
      expect(snapshot.movementTarget).not.toBeNull();
      expect(
        stepRegion(snapshot, 0.1, { autoPause: { firstDetection: true, identification: true } })
          .pauseReason,
      ).toBeNull();
    },
  );
});

describe('Movement while the region is closed', () => {
  it('matches three active hours of seeded movement without advancing the player or scouting', () => {
    configureGameRng({ mode: 'seeded', seed: 71 });
    const active = new RegionController(
      simulation({ a: group(), b: group({ position: { x: 600, y: 700 } }) }),
      (value) => ({ simulation: structuredClone(value) }),
    );
    active.togglePause();
    active.advance(180 / GAME_MINUTES_PER_REAL_SECOND);
    const next = gameRng();
    configureGameRng({ mode: 'seeded', seed: 71 });
    const closed = simulation({ a: group(), b: group({ position: { x: 600, y: 700 } }) });
    catchUpGroups(
      testRegionSnapshot(closed.pois, closed.size, closed.currentTime + 180 * 60_000),
      180,
    );
    for (const id of ['a', 'b']) {
      expect(groupDestination(closed.pois[id])).toEqual(
        groupDestination(active.getSimulation().pois[id]),
      );
      expect(
        regionDistance(closed.pois[id].position, active.getSimulation().pois[id].position),
      ).toBeLessThan(1e-7);
    }
    expect(closed.partyPosition).toEqual({ x: 100, y: 100 });
    expect(gameRng()).toBe(next);
  });

  it.each([24 * 60, 3 * 24 * 60])(
    'approximates %i minutes within the map and reachable distance, preserving standing/held POIs',
    (minutes) => {
      configureGameRng({ mode: 'seeded', seed: 177 });
      const pois = {
        a: group({ movement: { speed: MIN_GROUP_WALK_SPEED, behavior: 'wander' } }),
        held: group(),
        standing: group({ movement: { speed: 20, behavior: 'stationary' } }),
      };
      const before = structuredClone(pois);
      const size = { width: 16000, height: 16000 };
      catchUpGroups(testRegionSnapshot(pois, size, minutes * 60_000), minutes, 'held');
      expect(pois.held).toEqual(before.held);
      expect(pois.standing).toEqual(before.standing);
      expect(pois.a.position.x).toBeGreaterThanOrEqual(0);
      expect(pois.a.position.x).toBeLessThanOrEqual(size.width);
      expect(pois.a.position.y).toBeGreaterThanOrEqual(0);
      expect(pois.a.position.y).toBeLessThanOrEqual(size.height);
      expect(regionDistance(pois.a.position, before.a.position)).toBeLessThanOrEqual(
        MIN_GROUP_WALK_SPEED * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * minutes + 1e-8,
      );
      if (minutes > 1440) expect(pois.a.group?.awareness.maneuver).toEqual({ type: 'ordinary' });
      else expect(groupDestination(pois.a)).toBeDefined();
    },
  );
});
