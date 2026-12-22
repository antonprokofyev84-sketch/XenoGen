import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PLAYER_REGION_SPEED, REGION_POI_CONTACT_DISTANCE } from '@/data/region.rules';
import { createRegionBattle } from '@/systems/region/groupBattle';
import { battleContact } from '@/systems/region/groupContacts';
import { stepRegion } from '@/systems/region/stepRegion';
import { createTestGroup } from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { PoiDiscoveryState, RegionPoi, RegionSimulation } from '@/types/region.types';

import {
  detectionRange,
  resolvePlayerScoutProfile,
  resolveScoutDiscovery,
  scoutRegionPois,
} from './playerScouting';

function simulation(): RegionSimulation {
  return {
    travelMode: 'normal',
    partyBaseSpeed: PLAYER_REGION_SPEED,
    activeBattles: [],
    cellId: '0-0',
    nextDynamicPoiSequence: 1,
    groupBattles: [],
    playerProfile: { faction: 'player', power: 1, prosperity: 0 },
    size: { width: 1600, height: 1600 },
    currentTime: 0,
    partyPosition: { x: 0, y: 0 },
    movementTarget: null,
    members: [],
    camp: null,
    scout: resolvePlayerScoutProfile(),
    pois: {},
  };
}

function poi(
  x: number,
  y: number,
  difficulty: number,
  discoveryState: PoiDiscoveryState = 'hidden',
): RegionPoi {
  return {
    templateId: 'fixtureHub',
    lifetimeDaysLeft: null,
    position: { x, y },
    discoveryState,
    discoveryDifficulty: difficulty,
  };
}

beforeEach(() => configureGameRng({ mode: 'random' }));
afterEach(() => {
  vi.restoreAllMocks();
  configureGameRng({ mode: 'random' });
});

describe('Player scouting rules', () => {
  it('splits a fractional step at the world mark and rolls only once at that time', () => {
    const sim = simulation();
    const mark = new Date('2069-05-10T10:05:00').getTime();
    sim.currentTime = mark - 1234;
    sim.pois.cache = poi(0, 0, 100);
    configureGameRng({ mode: 'seeded', seed: 812 });
    const expected = createSeededRng(812);

    expect(stepRegion(sim, 0.1).minutes).toBeCloseTo(1234 / 60_000, 10);
    expect(sim.currentTime).toBe(mark);
    expected();
    stepRegion(sim, 0);
    stepRegion(sim, 0.1);
    expect(sim.pois.cache.discoveryState).toBe('hidden');
    expect(gameRng()).toBe(expected());
  });

  it('scouts other sites at arrival and keeps the selected POI as the pause reason', () => {
    const sim = simulation();
    sim.currentTime = 4 * 60_000;
    sim.pois.site = poi(PLAYER_REGION_SPEED + REGION_POI_CONTACT_DISTANCE, 0, 100, 'unknown');
    sim.pois.group = { ...poi(100, 0, 0), ...createTestGroup({}) };
    const target = { type: 'poi', poiId: 'site' } as const;
    sim.movementTarget = target;
    configureGameRng({ mode: 'seeded', seed: 12 });
    const expected = createSeededRng(12);
    expect(stepRegion(sim, 1).pauseReason).toEqual({ type: 'arrived', target });
    expect(sim.pois.site.discoveryState).toBe('revealed');
    expect(sim.pois.group.discoveryState).toBe('revealed');
    expected();
    expect(gameRng()).toBe(expected());
  });

  it('scouts the battle center once per check without revealing either participant or pausing', () => {
    configureGameRng({ mode: 'seeded', seed: 1 });
    const snapshot = simulation();
    snapshot.pois.a = { ...poi(180, 0, 0), ...createTestGroup({}) };
    snapshot.pois.b = { ...poi(200, 0, 0, 'unknown'), ...createTestGroup({}) };
    const battle = createRegionBattle(snapshot.pois, battleContact('a', 'b'), 0);
    snapshot.activeBattles.push(battle);
    const expected = createSeededRng(1);
    expected(); // Условия боя.

    snapshot.partyPosition.x = -20;
    expect(scoutRegionPois(snapshot)).toBe(false);
    expect(battle.discoveryState).toBe('hidden');
    snapshot.partyPosition.x = 0;
    // На расстоянии 190 возможны 15..30. Второе значение seed 1 слишком мало для обнаружения.
    expect(scoutRegionPois(snapshot)).toBe(false);
    expected();
    expect(battle.discoveryState).toBe('hidden');
    snapshot.partyPosition.x = 3;
    expect(scoutRegionPois(snapshot)).toBe(false);
    expected();
    expect(battle.discoveryState).toBe('unknown');
    snapshot.partyPosition.x = 190;
    expect(scoutRegionPois(snapshot)).toBe(false);
    expected();
    expect(battle.discoveryState).toBe('revealed');
    scoutRegionPois(snapshot);
    expect(snapshot.pois.a.discoveryState).toBe('hidden');
    expect(snapshot.pois.b.discoveryState).toBe('unknown');
    expect(gameRng()).toBe(expected());
  });

  it('uses a stable inner plateau and fades both bounds to zero in the outer ring', () => {
    const profile = resolvePlayerScoutProfile();
    expect(profile).toEqual({ strength: 50, innerRadius: 180, outerRadius: 205 });
    expect(detectionRange(profile, 0)).toEqual({ min: 50, max: 50 });
    expect(detectionRange(profile, 90)).toEqual({ min: 37, max: 50 });
    expect(detectionRange(profile, 180)).toEqual({ min: 25, max: 50 });
    expect(detectionRange(profile, 205)).toEqual({ min: 0, max: 0 });
  });

  it.each([
    ['hidden', 0, 50, 'hidden'],
    ['hidden', 39, 50, 'hidden'],
    ['hidden', 40, 50, 'unknown'],
    ['hidden', 49, 50, 'unknown'],
    ['hidden', 50, 50, 'revealed'],
    ['hidden', 0, 0, 'revealed'],
    ['unknown', 0, 50, 'unknown'],
    ['unknown', 50, 50, 'revealed'],
  ] as const)(
    'resolves %s with roll %i and difficulty %i to %s',
    (current, roll, difficulty, expected) => {
      expect(resolveScoutDiscovery(current, roll, difficulty)).toBe(expected);
    },
  );

  it('can roll both inclusive plateau bounds in one roll', () => {
    const source = vi.spyOn(Math, 'random').mockReturnValue(0);
    const snapshot = simulation();
    snapshot.pois.site = poi(180, 0, 50);
    expect(scoutRegionPois(snapshot)).toBe(false);
    expect(snapshot.pois.site.discoveryState).toBe('hidden');
    source.mockReturnValue(1 - Number.EPSILON);
    expect(scoutRegionPois(snapshot)).toBe(false);
    expect(snapshot.pois.site.discoveryState).toBe('revealed');
    expect(source).toHaveBeenCalledTimes(2);
  });

  it('uses uncompressed distance, includes the edge, and skips known or out-of-radius POIs', () => {
    const source = vi.spyOn(Math, 'random').mockReturnValue(1 - Number.EPSILON);
    const snapshot = simulation();
    snapshot.pois.horizontal = poi(205, 0, 0);
    snapshot.pois.vertical = poi(0, 205, 0);
    snapshot.pois.outside = poi(0, 206, 0);
    snapshot.pois.known = poi(0, 0, 0, 'revealed');
    scoutRegionPois(snapshot);
    expect(snapshot.pois.horizontal.discoveryState).toBe('revealed');
    expect(snapshot.pois.vertical.discoveryState).toBe('revealed');
    expect(snapshot.pois.outside.discoveryState).toBe('hidden');
    expect(source).toHaveBeenCalledTimes(2);
  });

  it('floors fractional effective strength before rolling', () => {
    vi.spyOn(Math, 'random').mockReturnValue(1 - Number.EPSILON);
    const snapshot = simulation();
    snapshot.pois.site = poi(192.25, 0, 26);
    scoutRegionPois(snapshot);
    expect(snapshot.pois.site.discoveryState).toBe('unknown');
  });

  it('cannot overcome a threshold above effective strength by repeated attempts', () => {
    configureGameRng({ mode: 'seeded', seed: 782 });
    const snapshot = simulation();
    snapshot.pois.hidden = poi(192.25, 0, 50);
    snapshot.pois.unknown = poi(192.25, 0, 50, 'unknown');
    for (let attempt = 0; attempt < 100; attempt++) scoutRegionPois(snapshot);
    expect(snapshot.pois.hidden.discoveryState).toBe('hidden');
    expect(snapshot.pois.unknown.discoveryState).toBe('unknown');
  });

  it('keeps discovery monotonic and does not roll after full revelation', () => {
    const source = vi
      .spyOn(Math, 'random')
      .mockReturnValueOnce(40 / 51)
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(1 - Number.EPSILON);
    const snapshot = simulation();
    snapshot.pois.site = poi(180, 0, 50);
    for (const discoveryState of ['unknown', 'unknown', 'revealed', 'revealed']) {
      scoutRegionPois(snapshot);
      expect(snapshot.pois.site.discoveryState).toBe(discoveryState);
    }
    expect(source).toHaveBeenCalledTimes(3);
  });
});
