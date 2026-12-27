import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ESCORT_TEMPLATES } from '@/data/initial/fixtures/escort.fixture';
import { battleKey, createParticipant } from '@/systems/region/battleParticipants';
import { reviewVolunteers } from '@/systems/region/battleVolunteers';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { availableRegionPois, resolveBattleTicks } from '@/systems/region/groupBattle';
import {
  battleContact,
  joinReinforcements,
  orderBattleAssist,
  startGroupBattles,
} from '@/systems/region/groupContacts';
import { createGroupGoal } from '@/systems/region/groupPatrol';
import * as reactions from '@/systems/region/groupReaction';
import { planGroupStep } from '@/systems/region/groupStep';
import {
  createTestGroup,
  testRegionSnapshot,
  testVolunteerOrder,
} from '@/systems/region/testGroup';
import * as rng from '@/systems/rolls/rng';
import type { RegionPoi } from '@/types/region.types';

const seed = (value: number) => rng.configureGameRng({ mode: 'seeded', seed: value });
beforeEach(() => seed(38));
afterEach(() => {
  vi.restoreAllMocks();
  rng.configureGameRng({ mode: 'random' });
});

function squad(faction: string, headcount = 1, x = 600) {
  return {
    ...createTestGroup({
      faction,
      headcount,
      windows: { attack: { max: 100 }, help: { max: 100 } },
    }),
    position: { x, y: 600 },
    discoveryState: 'hidden',
    discoveryDifficulty: 0,
    lifetimeDaysLeft: null,
    templateId: 'fixturePatrol',
  } satisfies RegionPoi;
}

function scene(attackers = 1, defenders = 1) {
  const a = squad('raiders', attackers);
  const b = squad('independents', defenders);
  const sim = testRegionSnapshot({ a, b }, { width: 1600, height: 1600 }, 0);
  const [battle] = startGroupBattles(sim.pois, sim.activeBattles, [battleContact('a', 'b')], 0);
  return { sim, battle, a, b };
}

describe('Readiness on arrival', () => {
  it.each([true, false])(
    'reserves one voluntary place per caravan only on acceptance, first ready = %s',
    (ready) => {
      const { sim, battle } = scene();
      sim.pois.caravan = squad('traders');
      const arrivals = ['d', 'c'].map((poiId) => {
        const guard = squad('independents');
        guard.group.longTermGoal = {
          type: 'escort',
          escortTargetId: 'caravan',
          followDistance: 74,
        };
        if (poiId === 'c' && !ready) guard.group.windows = {};
        sim.pois[poiId] = guard;
        orderBattleAssist(sim, poiId, battle, testVolunteerOrder(1));
        return { poiId, battleId: battleKey(battle) };
      });
      joinReinforcements(sim, availableRegionPois(sim.pois, sim.activeBattles), arrivals);
      expect(battle.sides[1].map((p) => p.poiId)).toEqual(['b', ready ? 'c' : 'd']);
      expect(battle.consideredBy[ready ? 'd' : 'c']).toBe(true);
    },
  );

  it.each([
    [70, true],
    [80, true],
    [60, true],
    [59, false],
    [0, false],
  ] as const)(
    'compares %i with the unrounded original 70 and consumes just the conditional roll',
    (pNow, joined) => {
      const { sim, battle } = scene();
      const c = squad('independents');
      sim.pois.c = c;
      c.group.windows = { help: { max: pNow } };
      orderBattleAssist(sim, 'c', battle, { ...testVolunteerOrder(1), pStart: 70 });
      // 85,1014% — между 59/70 и 60/70.
      seed(41);
      const chance = vi.spyOn(rng, 'rollChance');
      const intent = vi.spyOn(reactions, 'rollIntent');
      const step = planGroupStep(sim);
      expect(step.minutes).toBe(0);
      const free = step.finish(0);
      expect(chance.mock.calls).toEqual(pNow < 70 ? [[pNow / 70]] : []);
      expect(intent).not.toHaveBeenCalled();
      expect(battle.sides[1].map((p) => p.poiId)).toEqual(joined ? ['b', 'c'] : ['b']);
      expect(c.group.awareness.maneuver).toEqual({ type: 'ordinary' });
      expect(free.c).toBe(joined ? undefined : c);
      if (!joined) {
        expect(battle.consideredBy.c).toBe(true);
        expect(planGroupStep(sim).minutes).toBeGreaterThan(0);
      }
    },
  );

  it.each([false, true])(
    'evaluates two volunteers and the signalled guard against the old side (reverse %s)',
    (reverse) => {
      const { sim, battle } = scene(20, 10);
      const guard = squad('independents', 10);
      guard.group.longTermGoal = createGroupGoal({
        ...ESCORT_TEMPLATES.fixturePatrol.movement,
        escortTargetId: 'b',
      });
      sim.pois.guard = guard;
      for (const id of reverse ? ['d', 'c'] : ['c', 'd']) {
        const poi = squad('independents', 10);
        // До пополнения W0 = 6,24%. После любой десятки W0 = 49,97%, помощь закрылась бы.
        poi.group.windows = { help: { max: 100, to: 20, slope: 5 } };
        sim.pois[id] = poi;
        orderBattleAssist(sim, id, battle, testVolunteerOrder(1));
      }
      const before = rng.createSeededRng(38);
      before();
      planGroupStep(sim).finish(0);
      expect(battle.consideredBy.guard).toBe(true);
      expect(guard.group.awareness.maneuver.type).toBe('ordinary');
      expect(battle.sides[1].map((p) => p.poiId)).toEqual(['b', 'c', 'd', 'guard']);
      expect(rng.gameRng()).toBe(before());
    },
  );

  it('distributes conditional rolls by ID for either order of the arrival list', () => {
    function run(reverse: boolean) {
      seed(38);
      const { sim, battle } = scene();
      const arrivals = ['c', 'd'].map((poiId) => {
        const poi = squad('independents');
        poi.group.windows = { help: { max: 50 } };
        sim.pois[poiId] = poi;
        orderBattleAssist(sim, poiId, battle, testVolunteerOrder(1));
        return { poiId, battleId: battleKey(battle) };
      });
      seed(1);
      joinReinforcements(
        sim,
        availableRegionPois(sim.pois, sim.activeBattles),
        reverse ? arrivals.reverse() : arrivals,
      );
      return { battle, next: rng.gameRng() };
    }
    const expected = run(false);
    expect(expected.battle.sides[1].map((p) => p.poiId)).toEqual(['b', 'd']);
    expect(run(true)).toEqual(expected);
  });
});

describe('Changes while a volunteer is on the way', () => {
  it('continues despite a loss of readiness and only refuses at the contact radius in the background', () => {
    const { sim, battle } = scene(20, 10);
    const first = squad('independents', 10);
    const later = squad('independents', 10, 650);
    later.group.windows = { help: { max: 100, to: 20, slope: 5 } };
    Object.assign(sim.pois, { first, later });
    orderBattleAssist(sim, 'later', battle, testVolunteerOrder(1));
    orderBattleAssist(sim, 'first', battle, testVolunteerOrder(1));
    const chance = vi.spyOn(rng, 'rollChance');
    planGroupStep(sim).finish(0);
    expect(battle.sides[1].map((p) => p.poiId)).toEqual(['b', 'first']);
    expect(later.group.awareness.maneuver.type).toBe('assist');
    expect(later.group.awareness.maneuver).toMatchObject({ order: testVolunteerOrder(1) });
    expect(chance).not.toHaveBeenCalled();
    sim.currentTime = 4 * 60_000;
    catchUpGroups(sim, 4);
    expect(chance.mock.calls).toEqual([[0]]);
    expect(battle.consideredBy.later).toBe(true);
    expect(later.group.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(later.position.x).toBeCloseTo(626);
    expect(battle.sides[1].map((p) => p.poiId)).toEqual(['b', 'first']);
  });

  it('never switches sides or revives a cancelled order when known factions trade places', () => {
    const { sim, battle } = scene();
    const patrol = squad('independents', 1, 1100);
    sim.pois.patrol = patrol;
    orderBattleAssist(sim, 'patrol', battle, testVolunteerOrder(1));
    patrol.group.awareness.detour = { destination: battle.position, waypoint: { x: 750, y: 680 } };
    const roll = vi.spyOn(reactions, 'rollIntent');
    const [left, right] = battle.sides;
    [left[0], right[0]] = [right[0], left[0]];
    reviewVolunteers(sim.pois, battle, 'arrival');
    expect(battle.consideredBy.patrol).toBe(true);
    expect(patrol.group.awareness).toEqual({ observations: {}, maneuver: { type: 'ordinary' } });
    [left[0], right[0]] = [right[0], left[0]];
    reviewVolunteers(sim.pois, battle, 'arrival');
    expect(roll).not.toHaveBeenCalled();
    expect(patrol.group.awareness.maneuver.type).toBe('ordinary');
    expect(battle.consideredBy.patrol).toBe(true);
  });
  it.each(['neutral', 'hostile'] as const)(
    'rolls every new faction once before acting on a %s intention',
    (intent) => {
      const { sim, battle } = scene();
      const patrol = squad('independents', 1, 1100);
      sim.pois.patrol = patrol;
      const order = { ...testVolunteerOrder(1), pStart: 72.125 };
      orderBattleAssist(sim, 'patrol', battle, order);
      const rolls = vi
        .spyOn(reactions, 'rollIntent')
        .mockReturnValueOnce(intent)
        .mockReturnValueOnce('neutral');
      const chance = vi.spyOn(rng, 'rollChance');
      for (const [id, faction] of [
        ['c', 'traders'],
        ['d', 'scavengers'],
        ['e', 'traders'],
      ]) {
        sim.pois[id] = squad(faction);
        orderBattleAssist(sim, id, battle, {
          ...testVolunteerOrder(1),
          intents: { raiders: 'hostile', independents: 'neutral' },
        });
      }
      planGroupStep(sim).finish(0);
      expect(battle.sides[1].map((p) => p.poiId)).toEqual(['b', 'c', 'd', 'e']);
      expect(rolls.mock.calls).toEqual([[0], [0]]);
      expect(chance).not.toHaveBeenCalled();
      expect(order.intents).toEqual({
        raiders: 'hostile',
        independents: 'sympathetic',
        scavengers: intent,
        traders: 'neutral',
      });
      expect(order.pStart).toBe(72.125);
      if (intent === 'hostile') {
        expect(battle.consideredBy.patrol).toBe(true);
        expect(patrol.group.awareness.maneuver).toEqual({ type: 'ordinary' });
      } else {
        expect(patrol.group.awareness.maneuver).toMatchObject({
          type: 'assist',
          order,
          battleId: battleKey(battle),
        });
      }
    },
  );

  it.each([false, true])(
    'checks remaining motives when the last ally is killed (another motive %s)',
    (hasMotive) => {
      const { sim, battle, a } = scene();
      a.group.faction = 'beasts';
      const patrol = squad('scavengers', 1, 1100);
      const ally = squad('traders');
      sim.pois.patrol = patrol;
      sim.pois.d = ally;
      battle.sides[1].push(createParticipant('d', ally));
      // После гибели b у наблюдателя останется одна симпатия к нейтральной фракции или ни одной.
      orderBattleAssist(sim, 'patrol', battle, {
        ...testVolunteerOrder(1),
        intents: {
          beasts: 'neutral',
          independents: 'sympathetic',
          traders: hasMotive ? 'sympathetic' : 'neutral',
        },
      });
      const roll = vi.spyOn(reactions, 'rollIntent');
      sim.currentTime = 5 * 60_000;
      const outcomes = resolveBattleTicks(sim, sim.currentTime);
      expect(outcomes).toMatchObject([{ loserIds: ['b'], winnerIds: null }]);
      expect(roll).not.toHaveBeenCalled();
      if (!hasMotive) {
        expect(battle.consideredBy.patrol).toBe(true);
        expect(patrol.group.awareness.maneuver).toEqual({ type: 'ordinary' });
        return;
      }
      expect(patrol.group.awareness.maneuver.type).toBe('assist');
      sim.pois.e = squad('independents');
      orderBattleAssist(sim, 'e', battle, {
        ...testVolunteerOrder(1),
        intents: { beasts: 'hostile', traders: 'neutral' },
      });
      planGroupStep(sim).finish(0);
      expect(battle.sides[1].map((p) => p.poiId)).toEqual(['d', 'e']);
      expect(roll).not.toHaveBeenCalled();
      expect(patrol.group.awareness.maneuver).toMatchObject({
        type: 'assist',
        order: { side: 1, pStart: 100, intents: { independents: 'sympathetic' } },
      });
    },
  );
});
