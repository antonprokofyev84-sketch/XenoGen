import { afterEach, expect, it } from 'vitest';

import { createParticipant } from '@/systems/region/battleParticipants';
import { createRegionBattle, resolveRegionBattleTick } from '@/systems/region/groupBattle';
import { resolveGroupCharacteristics } from '@/systems/region/groupCharacteristics';
import { createTestGroup } from '@/systems/region/testGroup';
import { winChance } from '@/systems/region/winChance';
import { configureGameRng, randomInt } from '@/systems/rolls/rng';
import type { RegionPoi } from '@/types/region.types';

const extended = process.env.REGION_ACCEPTANCE === '1';
const seed = 812;

function formation(prefix: string) {
  return Array.from({ length: randomInt(2, 3) }, (_, index) => {
    const levels = { threat: randomInt(7, 9), techLevel: 0, contamination: 0, prosperity: 0 };
    const { fighterPower } = resolveGroupCharacteristics('patrol', levels);
    const headcount = randomInt(1, 5);
    const poi = {
      ...createTestGroup({ headcount, fighterPower }),
      regionLevelOverrides: levels,
      position: { x: 600, y: 600 },
      discoveryState: 'hidden',
      discoveryDifficulty: 0,
      lifetimeDaysLeft: null,
      templateId: 'fixturePatrol',
    } satisfies RegionPoi;
    return { id: prefix + index, poi, headcount };
  });
}

/** В каждой серии заново создаём бой и очереди. Между боями достаточно восстановить численность и удалённые POI. */
function compare(a: ReturnType<typeof formation>, b: ReturnType<typeof formation>, runs: number) {
  const first = a.map(({ poi }) => poi.group);
  const second = b.map(({ poi }) => poi.group);
  const estimate = [winChance(first, second), winChance(second, first)];
  const all = [...a, ...b];
  const pois: Record<string, RegionPoi> = {};
  const wins = [0, 0];
  const contact = { pair: [a[0].id, b[0].id] as const, initiatorId: a[0].id };
  for (let trial = 0; trial < runs; trial++) {
    for (const { id, poi, headcount } of all) {
      poi.group.headcount = headcount;
      pois[id] = poi;
    }
    const battle = createRegionBattle(pois, contact, 0);
    for (let i = 1; i < a.length; i++) battle.sides[0].push(createParticipant(a[i].id, a[i].poi));
    for (let i = 1; i < b.length; i++) battle.sides[1].push(createParticipant(b[i].id, b[i].poi));
    while (battle.sides[0].length && battle.sides[1].length) resolveRegionBattleTick(pois, battle);
    if (battle.sides[0].length) wins[0]++;
    if (battle.sides[1].length) wins[1]++;
  }
  return estimate.map((p, i) => Math.abs(p - (100 * wins[i]) / runs));
}

afterEach(() => configureGameRng({ mode: 'random' }));

it('compares both forecasts against the actual battle engine for mixed groups', () => {
  configureGameRng({ mode: 'seeded', seed });
  const runs = extended ? 60_000 : 500;
  const pairs = Array.from(
    { length: extended ? 320 : 6 },
    () => [formation('a'), formation('b')] as const,
  );
  const errors = pairs.flatMap(([a, b]) => compare(a, b, runs));
  const mean = errors.reduce((sum, n) => sum + n, 0) / errors.length;
  if (extended)
    console.info({
      seed,
      pairs: pairs.length,
      runs,
      mean,
      withinTwo: errors.filter((n) => n <= 2).length,
      max: Math.max(...errors),
    });
  expect(errors).toHaveLength(pairs.length * 2);
  expect(mean).toBeLessThan(extended ? 2 : 5);
}, 900_000);
