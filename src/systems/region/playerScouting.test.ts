import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PLAYER_REGION_SPEED } from '@/data/region.rules';
import { createRegionBattle } from '@/systems/region/groupBattle';
import { battleContact } from '@/systems/region/groupContacts';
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
    nextPoiSequence: 1,
    groupBattles: [],
    playerProfile: { faction: 'player', power: 1, prosperity: 0 },
    size: { width: 1600, height: 1600 },
    currentTime: 0,
    partyPosition: { x: 0, y: 0 },
    movementTarget: null,
    members: [],
    camp: null,
    scout: { ...resolvePlayerScoutProfile(), minutesLeft: 5 },
    pois: {},
  };
}

function poi(
  x: number,
  y: number,
  difficulty: number,
  discovery: PoiDiscoveryState = 'hidden',
): RegionPoi {
  return {
    templateId: 'fixtureHub',
    lifetimeDaysLeft: null,
    position: { x, y },
    discovery,
    discoveryDifficulty: difficulty,
  };
}

beforeEach(() => configureGameRng({ mode: 'random' }));
afterEach(() => {
  vi.restoreAllMocks();
  configureGameRng({ mode: 'random' });
});

describe('Player scouting rules', () => {
  it('scouts the battle center once per check without revealing either participant or pausing', () => {
    configureGameRng({ mode: 'seeded', seed: 1 });
    const snapshot = simulation();
    snapshot.pois.a = { ...poi(180, 0, 0), group: createTestGroup({}) };
    snapshot.pois.b = { ...poi(200, 0, 0, 'unknown'), group: createTestGroup({}) };
    const battle = createRegionBattle(snapshot.pois, battleContact('a', 'b'), 0);
    snapshot.activeBattles.push(battle);
    const expected = createSeededRng(1);
    expected(); // Условия боя.

    snapshot.partyPosition.x = -20;
    expect(scoutRegionPois(snapshot)).toBe(false);
    expect(battle.discovery).toBe('hidden');
    snapshot.partyPosition.x = 0;
    // На расстоянии 190 возможны 15..30. Второе значение seed 1 слишком мало для обнаружения.
    expect(scoutRegionPois(snapshot)).toBe(false);
    expected();
    expect(battle.discovery).toBe('hidden');
    snapshot.partyPosition.x = 3;
    expect(scoutRegionPois(snapshot)).toBe(false);
    expected();
    expect(battle.discovery).toBe('unknown');
    snapshot.partyPosition.x = 190;
    expect(scoutRegionPois(snapshot)).toBe(false);
    expected();
    expect(battle.discovery).toBe('revealed');
    scoutRegionPois(snapshot);
    expect(snapshot.pois.a.discovery).toBe('hidden');
    expect(snapshot.pois.b.discovery).toBe('unknown');
    expect(gameRng()).toBe(expected());
  });

  it('uses a stable inner plateau and fades both bounds to zero in the outer ring', () => {
    const profile = resolvePlayerScoutProfile();
    expect(profile).toEqual({ strength: 50, innerRadius: 180, radius: 205 });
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
    expect(snapshot.pois.site.discovery).toBe('hidden');
    source.mockReturnValue(1 - Number.EPSILON);
    expect(scoutRegionPois(snapshot)).toBe(false);
    expect(snapshot.pois.site.discovery).toBe('revealed');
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
    expect(snapshot.pois.horizontal.discovery).toBe('revealed');
    expect(snapshot.pois.vertical.discovery).toBe('revealed');
    expect(snapshot.pois.outside.discovery).toBe('hidden');
    expect(source).toHaveBeenCalledTimes(2);
  });

  it('floors fractional effective strength before rolling', () => {
    vi.spyOn(Math, 'random').mockReturnValue(1 - Number.EPSILON);
    const snapshot = simulation();
    snapshot.pois.site = poi(192.25, 0, 26);
    scoutRegionPois(snapshot);
    expect(snapshot.pois.site.discovery).toBe('unknown');
  });

  it('cannot overcome a threshold above effective strength by repeated attempts', () => {
    configureGameRng({ mode: 'seeded', seed: 782 });
    const snapshot = simulation();
    snapshot.pois.hidden = poi(192.25, 0, 50);
    snapshot.pois.unknown = poi(192.25, 0, 50, 'unknown');
    for (let attempt = 0; attempt < 100; attempt++) scoutRegionPois(snapshot);
    expect(snapshot.pois.hidden.discovery).toBe('hidden');
    expect(snapshot.pois.unknown.discovery).toBe('unknown');
  });

  it('keeps discovery monotonic and does not roll after full revelation', () => {
    const source = vi
      .spyOn(Math, 'random')
      .mockReturnValueOnce(40 / 51)
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(1 - Number.EPSILON);
    const snapshot = simulation();
    snapshot.pois.site = poi(180, 0, 50);
    for (const discovery of ['unknown', 'unknown', 'revealed', 'revealed']) {
      scoutRegionPois(snapshot);
      expect(snapshot.pois.site.discovery).toBe(discovery);
    }
    expect(source).toHaveBeenCalledTimes(3);
  });
});
