import { afterEach, describe, expect, it } from 'vitest';

import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { chooseFleeTarget } from '@/systems/region/fleeSteering';
import { applyObservations } from '@/systems/region/groupManeuver';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { regionDistance } from '@/systems/region/movement';
import { createTestGroup, testObservation, testRegionSnapshot } from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { GroupAwareness, GroupFleeManeuver } from '@/types/groupReaction.types';
import type { RegionPoi, RegionPoint } from '@/types/region.types';

const size = { width: 1600, height: 1600 };
function rotation(quarterTurns: number) {
  return (point: RegionPoint): RegionPoint => {
    let result = point;
    for (let turn = 0; turn < quarterTurns; turn++)
      result = { x: size.width - result.y, y: result.x };
    return result;
  };
}

function clearance(from: RegionPoint, to: RegionPoint, threats: RegionPoint[]) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return Math.min(
    ...threats.map((point) => {
      const t = Math.max(
        0,
        Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / (dx * dx + dy * dy)),
      );
      return regionDistance(point, { x: from.x + t * dx, y: from.y + t * dy });
    }),
  );
}
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Boundary steering', () => {
  it('turns the same way at a vertical or horizontal edge under oblique pursuit', () => {
    const rotate = rotation(1);
    const position = { x: 65, y: 800 };
    const threat = { x: 130, y: 605 };
    const left = chooseFleeTarget(position, size, [threat], {
      type: 'flee',
      task: 'evade',
      direction: { x: 0, y: 1 },
    });
    const top = chooseFleeTarget(rotate(position), size, [rotate(threat)], {
      type: 'flee',
      task: 'evade',
      direction: { x: -1, y: 0 },
    });
    expect(top.x).toBeCloseTo(rotate(left).x, 8);
    expect(top.y).toBeCloseTo(rotate(left).y, 8);
  });

  it('abandons an edge direction when the next leg would approach a new threat', () => {
    const escape: GroupFleeManeuver = { type: 'flee', task: 'evade' };
    const start = chooseFleeTarget({ x: 680, y: 0 }, size, [{ x: 680, y: 40 }], escape);
    const threat = { x: 920, y: 60 };
    const end = chooseFleeTarget(start, size, [threat], escape);
    expect(clearance(start, end, [threat])).toBeGreaterThanOrEqual(
      0.95 * regionDistance(start, threat),
    );
  });
  it('turns more strongly inward when the same threat is observed closer to the edge', () => {
    const inward = (x: number) =>
      chooseFleeTarget({ x, y: 800 }, size, [{ x: x + 200, y: 800 }], {
        type: 'flee',
        task: 'evade',
        direction: { x: 0, y: 1 },
      }).x - x;
    expect(inward(20)).toBeGreaterThan(inward(120));
    expect(inward(20)).toBeGreaterThan(0);
  });
  it.each([0, 1, 2, 3])(
    'keeps a visible margin while fleeing toward edge %i under continuous pursuit',
    (side) => {
      const rotate = rotation(side);
      const margin = (p: RegionPoint) => Math.min(p.x, p.y, 1600 - p.x, 1600 - p.y);
      const maneuver: GroupFleeManeuver = { type: 'flee', task: 'evade' };
      let position = rotate({ x: 350, y: 800 });
      for (let i = 0; i < 12; i++) {
        // Преследователь держится в 200 единицах со стороны центра карты.
        const offset = rotate({ x: 1000, y: 800 });
        const threat = { x: position.x + offset.x - 800, y: position.y + offset.y - 800 };
        const next = chooseFleeTarget(position, size, [threat], maneuver);
        expect(margin(next)).toBeGreaterThanOrEqual(64);
        expect(clearance(position, next, [threat])).toBeGreaterThan(64);
        expect(regionDistance(position, next)).toBeGreaterThan(0);
        position = next;
      }
    },
  );

  it('turns away from a wall even when the safe turn briefly reduces distance to a distant pursuer', () => {
    const position = { x: 0, y: 800 };
    const threat = { x: 200, y: 800 };
    const maneuver: GroupFleeManeuver = {
      type: 'flee',
      task: 'evade',
      followingEdge: true,
      direction: { x: 0, y: 1 },
    };
    const next = chooseFleeTarget(position, size, [threat], maneuver);
    expect(next.x).toBeGreaterThan(0);
    expect(next.y).toBeGreaterThan(position.y);
    expect(clearance(position, next, [threat])).toBeGreaterThan(64);
  });

  it.each([130, 140, 150])(
    'keeps the whole section safe against equal and unequal threats at %i degrees near every edge',
    (degrees) => {
      for (const unequal of [false, true]) {
        for (let side = 0; side < 4; side++) {
          const rotate = rotation(side);
          const position = rotate({ x: 80, y: 800 });
          const half = (degrees * Math.PI) / 360;
          const threats = [200, unequal ? 350 : 200].map((distance, index) =>
            rotate({
              x: 80 + Math.cos(half) * distance,
              y: 800 + Math.sin(half) * distance * (index === 0 ? 1 : -1),
            }),
          );
          const target = chooseFleeTarget(position, size, threats, { type: 'flee', task: 'evade' });
          const before = Math.min(...threats.map((point) => regionDistance(position, point)));
          expect(clearance(position, target, threats)).toBeGreaterThanOrEqual(before * 0.95 - 1e-7);
          expect(
            Math.min(...threats.map((point) => regionDistance(target, point))),
          ).toBeGreaterThanOrEqual(before * 0.95);
          expect(target.x >= 0 && target.x <= 1600 && target.y >= 0 && target.y <= 1600).toBe(true);
        }
      }
    },
  );

  it.each([-1, 1])(
    'keeps wall side %i through repeated updates from the same threat, then leaves safely',
    (sign) => {
      const maneuver: GroupFleeManeuver = {
        type: 'flee',
        task: 'evade',
        direction: { x: 0, y: sign },
      };
      const awareness: GroupAwareness = { observations: {}, maneuver };
      let position = { x: 0, y: 800 };
      for (let i = 0; i < 3; i++) {
        const threat = { x: 200, y: position.y - sign * (2 + i) };
        applyObservations(
          { awareness: awareness, longTermGoal: { type: 'wander' } },
          position,
          {
            a: testObservation(threat, scriptedDecision('cowardly'), {
              previous: awareness.observations.a,
              time: i * 60000,
            }),
          },
          24,
          { pois: {}, activeBattles: [] },
        );
        const next = chooseFleeTarget(position, size, [threat], maneuver);
        expect((next.y - position.y) * sign).toBeGreaterThan(0);
        expect(clearance(position, next, [threat])).toBeGreaterThanOrEqual(
          regionDistance(position, threat) * 0.95 - 1e-7,
        );
        position = next;
      }
      const behind = { x: 0, y: position.y - sign * 200 };
      const next = chooseFleeTarget(position, size, [behind], maneuver);
      expect(next.x).toBeGreaterThan(0);
      expect((next.y - position.y) * sign).toBeGreaterThan(0);
      expect(maneuver.followingEdge).toBeUndefined();
    },
  );

  it('handles cancellation at a wall, coincidence and a tiny map without zero sections or RNG', () => {
    configureGameRng({ mode: 'seeded', seed: 33 });
    for (const dimensions of [size, { width: 8, height: 3 }]) {
      for (const position of [
        { x: 0, y: 0 },
        { x: dimensions.width, y: 0 },
        { x: dimensions.width, y: dimensions.height },
        { x: 0, y: dimensions.height },
        { x: dimensions.width / 2, y: dimensions.height / 2 },
      ]) {
        const threats = [
          position,
          { x: dimensions.width / 3, y: dimensions.height / 2 },
          { x: (dimensions.width * 2) / 3, y: dimensions.height / 2 },
        ];
        const target = chooseFleeTarget(position, dimensions, threats, {
          type: 'flee',
          task: 'evade',
        });
        expect(Number.isFinite(target.x) && Number.isFinite(target.y)).toBe(true);
        expect(
          target.x >= 0 &&
            target.x <= dimensions.width &&
            target.y >= 0 &&
            target.y <= dimensions.height,
        ).toBe(true);
        expect(regionDistance(position, target)).toBeGreaterThan(0);
      }
    }
    const target = chooseFleeTarget({ x: 0, y: 800 }, size, [{ x: 200, y: 800 }], {
      type: 'flee',
      task: 'evade',
    });
    expect(Math.abs(target.y - 800)).toBeGreaterThan(100);
    expect(gameRng()).toBe(createSeededRng(33)());
  });

  it('keeps evading a continuously observed threat away from the wall, then ends withdrawal on its own deadline', () => {
    configureGameRng({ mode: 'seeded', seed: 33 });
    const awareness: GroupAwareness = {
      observations: {
        $player: testObservation({ x: 200, y: 800 }, scriptedDecision('cowardly')),
      },
      maneuver: { type: 'flee', task: 'evade', direction: { x: 0, y: 1 } },
    };
    const poi: RegionPoi = {
      position: { x: 0, y: 800 },
      discoveryState: 'revealed',
      templateId: 'fixtureAggressiveGroup',
      lifetimeDaysLeft: null,
      discoveryDifficulty: 0,
      ...createTestGroup({
        faction: 'independents',
        groupReactionRules: { avoid: { max: 100 } },
        awareness,
      }),
    };
    for (let minute = 2; minute <= 8; minute += 2) {
      catchUpGroups(testRegionSnapshot({ poi }, size, minute * 60000), 2);
      expect(awareness.maneuver).toMatchObject({ type: 'flee', task: 'evade' });
      expect(poi.position.x).toBeGreaterThan(0);
      applyObservations(
        { awareness: awareness, longTermGoal: { type: 'wander' } },
        poi.position,
        {
          $player: testObservation({ x: 200, y: poi.position.y }, scriptedDecision('cowardly'), {
            previous: awareness.observations.$player,
            time: minute * 60000,
          }),
        },
        24,
        { pois: {}, activeBattles: [] },
      );
    }
    catchUpGroups(testRegionSnapshot({ poi }, size, 11 * 60000), 3);
    expect(awareness.maneuver).toMatchObject({ task: 'withdraw', until: 13 * 60000 });
    catchUpGroups(testRegionSnapshot({ poi }, size, 13 * 60000), 2);
    expect(awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(awareness.observations.$player.lastSeenAt).toBe(8 * 60000);
    expect(poi.position.x).toBeGreaterThan(32);
    expect(gameRng()).toBe(createSeededRng(33)());
  });

  it('does not sacrifice clearance to a nearby pursuer when turning from the wall', () => {
    const position = { x: 16, y: 800 };
    const threat = { x: 60, y: 800 };
    const next = chooseFleeTarget(position, size, [threat], {
      type: 'flee',
      task: 'evade',
      followingEdge: true,
      direction: { x: 0, y: 1 },
    });
    expect(clearance(position, next, [threat])).toBeGreaterThanOrEqual(44 - 1e-7);
    expect(regionDistance(next, threat)).toBeGreaterThan(44);
  });
});
