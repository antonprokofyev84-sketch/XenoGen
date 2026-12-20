import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE } from '@/data/region.rules';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { createRegionBattle } from '@/systems/region/groupBattle';
import { battleContact } from '@/systems/region/groupContacts';
import { createTestGroup, testRegionSnapshot } from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { RegionPoi } from '@/types/region.types';

vi.mock('@/data/initial/factions', () => ({
  FACTION_DEFINITIONS: {
    raiders: { nightlyReinforcementChance: 0.5 },
    testAlly: { nightlyReinforcementChance: 1 },
    testEnemy: { nightlyReinforcementChance: 0 },
  },
}));

const midnight = new Date('2069-05-11T00:00:00').getTime();
const size = { width: 50_000, height: 1600 };

function party(faction: string, headcount = 1) {
  return {
    position: { x: 100, y: 800 },
    discovery: 'hidden',
    templateId: 'fixtureAggressiveGroup',
    lifetimeDaysLeft: null,
    discoveryDifficulty: 10,
    group: createTestGroup({ faction, headcount, maxHeadcount: 3 }),
  } satisfies RegionPoi;
}

afterEach(() => configureGameRng({ mode: 'random' }));

describe('Nightly NPC reinforcements', () => {
  it('rolls independently in ID order only for depleted groups, once per midnight', () => {
    const pois = {
      b: party('raiders'),
      a: party('raiders'),
      c: party('testAlly'),
      d: party('testEnemy'),
      full: party('testAlly', 3),
    };
    configureGameRng({ mode: 'seeded', seed: 1 });
    const snapshot = testRegionSnapshot(pois, size, midnight - 1);
    catchUpGroups(snapshot, 1);
    expect(pois.c.group.headcount).toBe(1);
    snapshot.currentTime = midnight;
    catchUpGroups(snapshot, 1 / 60_000);
    expect(pois.c.group.headcount).toBe(2);
    snapshot.currentTime += 60_000;
    catchUpGroups(snapshot, 1);
    expect(pois.a.group.headcount).toBe(1);
    expect(pois.b.group.headcount).toBe(2);
    expect(pois.c.group.headcount).toBe(2);
    expect(pois.d.group.headcount).toBe(1);
    expect(pois.full.group.headcount).toBe(3);
    const reference = createSeededRng(1);
    for (let i = 0; i < 4; i++) reference();
    expect(gameRng()).toBe(reference());
  });

  it('skips both sides of an ongoing fight without changing their next volley', () => {
    const pois = { a: party('testAlly'), b: party('testAlly') };
    configureGameRng({ mode: 'seeded', seed: 45 });
    const battle = createRegionBattle(pois, battleContact('a', 'b'), midnight - 60_000);
    const snapshot = testRegionSnapshot(pois, size, midnight, [battle]);
    catchUpGroups(snapshot, 1);
    expect(pois.a.group.headcount).toBe(1);
    expect(pois.b.group.headcount).toBe(1);
    const reference = createSeededRng(45);
    reference(); // Условия при контакте.
    expect(gameRng()).toBe(reference());
  });

  it('adjusts patrol speed after each reinforcement and stops rolling at the template limit', () => {
    const patrol = party('testAlly');
    patrol.group.longTermGoal = {
      type: 'patrol',
      anchor: { type: 'point', position: { x: 49_000, y: 800 } },
      radius: 0,
    };
    configureGameRng({ mode: 'seeded', seed: 71 });
    const minutes = 3 * 1440;
    const snapshot = testRegionSnapshot({ patrol }, size, midnight + minutes * 60_000);
    catchUpGroups(snapshot, minutes);
    expect(patrol.group.headcount).toBe(3);
    const distance = (24 + 23.5 + 23) * 1440 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE;
    expect(patrol.position.x).toBeCloseTo(100 + distance, 6);
    const reference = createSeededRng(71);
    reference();
    reference();
    expect(gameRng()).toBe(reference());
  });
});
