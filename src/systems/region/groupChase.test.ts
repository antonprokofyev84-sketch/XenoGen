import { afterEach, describe, expect, it } from 'vitest';

import { GROUP_SAFE_DISTANCE } from '@/data/region.rules';
import { battleKey } from '@/systems/region/battleParticipants';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { safeClearance } from '@/systems/region/groupAvoidance';
import { advanceGroupAwareness } from '@/systems/region/groupAwareness';
import { nextChaseBoundary } from '@/systems/region/groupChase';
import {
  battleContact,
  orderBattleAssist,
  startGroupBattles,
} from '@/systems/region/groupContacts';
import { forgetObservation, threatPositions } from '@/systems/region/groupManeuver';
import { groupSpeed, prepareGroupMovement } from '@/systems/region/groupMovement';
import { observedTarget } from '@/systems/region/groupObservation';
import { checkChase, rollWindowContact } from '@/systems/region/groupReaction';
import { regionDistance } from '@/systems/region/movement';
import { stepRegion } from '@/systems/region/stepRegion';
import {
  createTestGroup,
  testObservation,
  testRegionSimulation,
  testRegionSnapshot,
  testVolunteerOrder,
} from '@/systems/region/testGroup';
import { advance } from '@/systems/region/testGroupContact';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type {
  EncounterAction,
  GroupAlert,
  GroupIntent,
  RegionGroupSimulation,
} from '@/types/groupReaction.types';
import type { RegionPoi, RegionSimulation } from '@/types/region.types';

const size = { width: 1600, height: 1600 };
const minute = 60_000;
const sight = { perception: 250, scouting: 100 };

function unit(x: number, overrides: Partial<RegionGroupSimulation> = {}) {
  return {
    templateId: 'fixtureCaravan',
    discoveryState: 'revealed',
    lifetimeDaysLeft: null,
    discoveryDifficulty: 0,
    position: { x, y: 800 },
    ...createTestGroup(overrides),
  } satisfies RegionPoi;
}

function seen(
  x: number,
  action: EncounterAction = 'avoid',
  intent: GroupIntent = 'hostile',
): GroupAlert {
  return testObservation({ x, y: 800 }, { intent, action });
}

function hunt(x: number, id: string) {
  const hunter = unit(x);
  hunter.group.awareness = {
    observations: { [id]: seen(800, 'attack') },
    maneuver: { type: 'pursue', targetId: id, task: 'moveToLastKnown' },
  };
  return hunter;
}

function scene(npc: ReturnType<typeof unit>, playerX: number): RegionSimulation {
  return testRegionSimulation({
    pois: { npc },
    size,
    partyBaseSpeed: 100,
    partyPosition: { x: playerX, y: 800 },
  });
}

afterEach(() => configureGameRng({ mode: 'random' }));

describe('Response to pursuit', () => {
  it.each([
    ['attack', 'hostile', false],
    ['avoid', 'hostile', true],
    ['neutral', 'sympathetic', false],
  ] as const)('uses no draws with %s and %s', (action, intent, flee) => {
    configureGameRng({ mode: 'seeded', seed: 7 });
    const record = seen(750, action, intent);
    expect(checkChase(unit(800).group, record, -100)).toBe(flee);
    expect(record.chaseResponse).toBeUndefined();
    expect(gameRng()).toBe(createSeededRng(7)());
  });

  it.each(['neutral', 'hostile'] as const)(
    'uses raw avoidance for neutral action with %s intent, once',
    (intent) => {
      const { group } = unit(800, {
        groupReactionRules: { attack: { max: 100 }, avoid: { max: 100 } },
      });
      const record = seen(680, 'neutral', intent);
      configureGameRng({ mode: 'seeded', seed: 9 });
      // 85% проходит по исходному окну 100%, но не по половине пересечения.
      expect(checkChase(group, record, -100)).toBe(true);
      expect(checkChase(group, structuredClone(record), 100)).toBe(true);
      expect(record).toMatchObject({
        intent,
        action: 'neutral',
        chaseResponse: 'flee',
      });
      const next = createSeededRng(9);
      next();
      next();
      expect(gameRng()).toBe(next());
    },
  );

  it('keeps the stay result after sympathy on the second roll', () => {
    configureGameRng({ mode: 'seeded', seed: 4 });
    const { group } = unit(800, { groupReactionRules: { avoid: { max: 100 } } });
    const record = seen(680, 'neutral', 'neutral');
    expect(checkChase(group, record, 0)).toBe(false);
    expect(checkChase(group, record, -100)).toBe(false);
    expect(record.chaseResponse).toBe('stay');
    const next = createSeededRng(4);
    next();
    expect(gameRng()).toBe(next());
  });

  it('gives 45 percent after neutral intent and 84 percent overall for pursued traders at -100', () => {
    configureGameRng({ mode: 'seeded', seed: 812 });
    const { group } = unit(800, { faction: 'traders', headcount: 10 });
    const target = { headcount: 10, fighterPower: 1 };
    const runs = 20000;
    let neutral = 0,
      avoid = 0,
      total = 0;
    const enemy = { ...target, position: { x: 670, y: 800 } };
    for (let i = 0; i < runs; i++) {
      const first = observedTarget(
        undefined,
        enemy,
        { intent: 'neutral', action: 'neutral' },
        0,
        0,
      );
      if (checkChase(group, first, 0)) neutral++;
      const decision = rollWindowContact(group, target, -100);
      if (decision.action === 'avoid') avoid++;
      const second = observedTarget(undefined, enemy, decision, 0, 0);
      if (checkChase(group, second, -100)) total++;
    }
    expect(Math.abs(neutral / runs - 0.45)).toBeLessThan(0.015);
    expect(Math.abs(avoid / runs - 0.6)).toBeLessThan(0.015);
    expect(Math.abs(total / runs - 0.84)).toBeLessThan(0.015);
  });
});

describe('Visible NPC pursuit', () => {
  it('freezes pursuits before applying flight, independent of insertion order', () => {
    function run(reverse: boolean) {
      const a = hunt(800, 'b');
      const b = unit(850, { scout: sight });
      const c = hunt(620, 'a');
      a.group.scout = sight;
      a.group.awareness.observations.c = seen(620);
      b.group.awareness.observations.a = seen(800, 'neutral', 'neutral');
      b.group.faction = 'independents';
      b.group.groupReactionRules = { avoid: { max: 100 } };
      configureGameRng({ mode: 'seeded', seed: 12 });
      const pois = reverse ? { c, b, a } : { a, b, c };
      const snapshot = testRegionSnapshot(pois, size, 0);
      advanceGroupAwareness(snapshot, 2, 2 * minute);
      expect(a.group.awareness.maneuver.type).toBe('flee');
      expect(b.group.awareness.maneuver.type).toBe('flee');
      return { a, b, next: gameRng() };
    }
    expect(run(true)).toEqual(run(false));
  });

  it.each([false, true])(
    'interrupts a voluntary assist but keeps contracted defense (contract=%s)',
    (contract) => {
      const a = unit(800, {
        scout: sight,
        employerFactionId: contract ? 'traders' : undefined,
      });
      const { awareness } = a.group;
      awareness.observations.b = seen(680);
      const free = { a, b: hunt(680, 'a') };
      const snapshot = testRegionSnapshot({ ...free, c: unit(1200), d: unit(1200) }, size, 0);
      configureGameRng({ mode: 'seeded', seed: 5 });
      const [battle] = startGroupBattles(
        snapshot.pois,
        snapshot.activeBattles,
        [battleContact('c', 'd')],
        0,
      );
      orderBattleAssist(
        snapshot,
        'a',
        battle,
        contract ? { type: 'escort', side: 1 } : testVolunteerOrder(1),
      );
      advanceGroupAwareness(snapshot, 2, 2 * minute, { observers: free });
      if (!contract) expect(awareness.maneuver).toMatchObject({ direction: { x: 1, y: 0 } });
      expect(awareness.maneuver.type).toBe(contract ? 'assist' : 'flee');
    },
  );

  it('responds only to the actual target and preserves decisions through loss of sight, stopping and resumption', () => {
    const a = unit(800, { scout: sight });
    const b = unit(850, { scout: sight });
    const c = hunt(600, 'a');
    for (const poi of [a, b]) poi.group.awareness.observations.c = seen(600);
    const pois = { c, b, a };
    const snapshot = testRegionSnapshot(pois, size, 0);
    const observe = (m: number) => advanceGroupAwareness(snapshot, 2, m * minute);
    configureGameRng({ mode: 'seeded', seed: 812 });
    observe(2);
    const aa = a.group.awareness,
      bb = b.group.awareness;
    expect(aa.maneuver.type).toBe('flee');
    expect(bb.observations.c.threat).toBeUndefined();
    c.position.x = 100;
    c.group.awareness.maneuver = { type: 'pursue', targetId: 'b', task: 'moveToLastKnown' };
    c.group.awareness.observations.b = seen(850, 'attack');
    observe(4);
    observe(6);
    expect(aa.observations.c.lastKnownPosition.x).toBe(600);
    expect(threatPositions(aa, 6 * minute)).toEqual([{ x: 600, y: 800 }]);
    expect(bb.maneuver.type).toBe('ordinary');
    c.position.x = 650;
    observe(8);
    expect(aa.maneuver.type).toBe('ordinary');
    expect(bb.maneuver.type).toBe('flee');
    c.group.awareness.maneuver.targetId = 'a';
    observe(10);
    expect(aa.observations.c.threat).toBe('pursuit');
    expect(aa.observations.c.chaseResponse).toBeUndefined();
    expect(aa.maneuver.type).toBe('flee');
    expect(bb.maneuver.type).toBe('ordinary');
  });

  it('sheds only the removed threat and immediately ends flight after the last removal', () => {
    const a = unit(800, { scout: sight });
    const pois = { a, b: hunt(700, 'a'), c: hunt(900, 'a') };
    const snapshot = testRegionSnapshot(pois, size, 0);
    const { awareness } = a.group;
    awareness.observations = { b: seen(700), c: seen(900) };
    configureGameRng({ mode: 'seeded', seed: 5 });
    advanceGroupAwareness(snapshot, 2, 2 * minute);
    prepareGroupMovement(snapshot);
    expect(awareness.maneuver).toHaveProperty('waypoint');
    forgetObservation(awareness, 'b', 2 * minute);
    expect(threatPositions(awareness, 2 * minute)).toEqual([{ x: 900, y: 800 }]);
    expect(awareness.maneuver).not.toHaveProperty('waypoint');
    forgetObservation(awareness, 'c', 2 * minute);
    expect(awareness.maneuver.type).toBe('ordinary');
  });

  it('leaves a stopped pursuer at the exact safe distance on the map and in catch-up', () => {
    const a = unit(800, { scout: sight });
    const b = hunt(710, 'a');
    const { awareness } = a.group;
    awareness.observations.b = seen(710);
    const pois = { a, b };
    const snapshot = testRegionSnapshot(pois, size, 0);
    configureGameRng({ mode: 'seeded', seed: 5 });
    advanceGroupAwareness(snapshot, 2, 2 * minute);
    b.group.awareness.maneuver = { type: 'ordinary' };
    advanceGroupAwareness(snapshot, 2, 4 * minute);
    expect(awareness.maneuver.type).toBe('flee');
    const map = scene(a, 1200);
    map.pois = pois;
    map.currentTime = 4 * minute;
    const closed = structuredClone(map);
    const step = stepRegion(map, 1);
    expect(step.minutes).toBeCloseTo(10 / (24 * 0.384 * 1.5));
    expect(awareness.maneuver.type).toBe('ordinary');
    expect(regionDistance(a.position, b.position)).toBeCloseTo(GROUP_SAFE_DISTANCE);
    closed.currentTime += minute;
    catchUpGroups(closed, 1);
    expect(closed.pois.a.group?.awareness.maneuver.type).toBe('ordinary');
    expect(closed.pois.a.position.x).toBeCloseTo(a.position.x);
  });
});

describe('Player proximity', () => {
  function crossing(x: number, y: number, vx: number, vy: number) {
    const npc = unit(0);
    const record = seen(x);
    npc.group.awareness.observations.$player = record;
    return nextChaseBoundary(prepareGroupMovement(testRegionSnapshot({ npc }, size, 0)), {
      position: { x, y: 800 + y },
      velocity: { x: vx, y: vy },
    }).minutes;
  }

  it('distinguishes inward movement from a tangent, a stop or a departure at the boundary', () => {
    expect(crossing(GROUP_SAFE_DISTANCE, 0, -1, 0)).toBe(0);
    expect(crossing(GROUP_SAFE_DISTANCE, 0, 0, 0)).toBe(Infinity);
    expect(crossing(GROUP_SAFE_DISTANCE, 0, 1, 0)).toBe(Infinity);
    expect(crossing(safeClearance, 0, 1, 0)).toBe(Infinity);
    expect(crossing(safeClearance, 50, 0, -1)).toBe(Infinity);
    expect(crossing(GROUP_SAFE_DISTANCE - 1, 0, 1, 0)).toBe(0);
  });

  it.each(['lost sight', 'expired memory', 'battle'])(
    'cancels a planned approach when the same instant brings %s',
    (event) => {
      configureGameRng({ mode: 'seeded', seed: 812 });
      const npc = unit(800);
      const sim = scene(npc, 800 + GROUP_SAFE_DISTANCE + 20);
      const { awareness } = npc.group;
      const record = seen(sim.partyPosition.x);
      awareness.observations.$player = record;
      if (event === 'expired memory') record.until = 2 * minute;
      if (event === 'lost sight') npc.group.scout = { ...sight, scouting: 0 };
      const { minutes, crossings } = nextChaseBoundary(prepareGroupMovement(sim), {
        position: sim.partyPosition,
        velocity: { x: -10, y: 0 },
      });
      expect(minutes).toBeCloseTo(2);
      expect(crossings).toEqual([{ id: 'npc', targetId: '$player', entering: true }]);
      sim.partyPosition.x = 800 + GROUP_SAFE_DISTANCE;
      sim.currentTime = 2 * minute;
      if (event === 'battle') {
        sim.pois.hunter = hunt(800, 'npc');
        startGroupBattles(
          sim.pois,
          sim.activeBattles,
          [battleContact('hunter', 'npc')],
          sim.currentTime,
        );
      }
      advanceGroupAwareness(sim, 2, sim.currentTime, { player: sim, crossings });
      if (event === 'lost sight') expect(record.lostSight).toBe(true);
      if (event === 'expired memory') expect(awareness.observations.$player).toBeUndefined();
      expect(record.threat).toBeUndefined();
      expect(awareness.maneuver.type).toBe('ordinary');
    },
  );

  it('uses both axes of relative velocity on oblique approaches', () => {
    expect(crossing(100, 100, -1, -2)).toBeCloseTo(20);
    const t = crossing(40, 100, 0.1, -2);
    expect(t).toBeGreaterThan(0);
    expect(t).toBeLessThan(5);
    expect(Math.hypot(40 + t * 0.1, 100 - t * 2)).toBeCloseTo(GROUP_SAFE_DISTANCE);
  });

  it('runs on close detection, stops at the outward crossing and resumes without another draw', () => {
    const npc = unit(800, {
      scout: sight,
      reputation: -100,
      groupReactionRules: { avoid: { max: 100 } },
    });
    npc.group.awareness.observations.$player = seen(730, 'neutral', 'neutral');
    const sim = scene(npc, 730);
    sim.currentTime = 2 * minute;
    configureGameRng({ mode: 'seeded', seed: 7 });
    advanceGroupAwareness(sim, 2, sim.currentTime, { player: sim });
    const { awareness } = npc.group;
    expect(awareness.maneuver.type).toBe('flee');
    sim.partyActivity = { type: 'point', position: { x: 100, y: 800 } };
    const result = stepRegion(sim, 1);
    expect(result.minutes).toBeCloseTo(30 / (100 + 24 * 0.384 * 1.5));
    expect(awareness.maneuver.type).toBe('ordinary');
    expect(awareness.observations.$player.chaseResponse).toBe('flee');
    expect(awareness.observations.$player.threat).toBeUndefined();
    // Уходим и возвращаемся, пока отряд восстанавливает потраченную на бег выносливость.
    const away = stepRegion(sim, 0.05).minutes;
    sim.partyActivity = { type: 'point', position: { x: 1300, y: 800 } };
    expect(stepRegion(sim, 1).minutes).toBeCloseTo(away);
    expect(awareness.maneuver.type).toBe('flee');
    const next = createSeededRng(7);
    for (let i = 0; i < 3; i++) next();
    expect(gameRng()).toBe(next());
  });

  it('discards the wander point even when flight ends before the next observation', () => {
    configureGameRng({ mode: 'seeded', seed: 11 });
    const waypoint = { x: 1400, y: 800 };
    const npc = unit(600, {
      longTermGoal: { type: 'wander', waypoint },
      scout: sight,
      reputation: -100,
      groupReactionRules: { avoid: { max: 100 } },
    });
    const sim = scene(npc, 695);
    sim.currentTime = 4.99 * minute;
    advance(sim, 0.01);
    const { awareness, longTermGoal } = npc.group;
    expect(awareness.observations.$player.action).toBe('avoid');
    expect(awareness.maneuver).toMatchObject({ type: 'flee', direction: { x: 1, y: 0 } });
    expect(longTermGoal).toEqual({ type: 'wander' });
    advance(sim, 0.8);
    expect(awareness.maneuver.type).toBe('ordinary');
    expect(longTermGoal).toHaveProperty('waypoint');
    expect(longTermGoal).not.toMatchObject({ waypoint });
  });

  it('clears the threat from a stationary player by the next observation after turning away', () => {
    configureGameRng({ mode: 'seeded', seed: 4 });
    const npc = unit(800, {
      faction: 'traders',
      scout: sight,
      reputation: -100,
      longTermGoal: {
        type: 'route',
        stops: [],
        finish: { type: 'point', position: { x: 0, y: 800 } },
      },
    });
    const sim = scene(npc, 690);
    sim.currentTime = 5 * minute;
    advanceGroupAwareness(sim, 5, sim.currentTime, { player: sim });
    const { awareness } = npc.group;
    expect(awareness.observations.$player.action).toBe('neutral');
    advance(sim, 1.3);
    expect(awareness.observations.$player.chaseResponse).toBe('flee');
    expect(regionDistance(npc.position, sim.partyPosition)).toBeGreaterThan(GROUP_SAFE_DISTANCE);
    advance(sim, 1.71);
    expect(awareness.observations.$player.lastSeenAt).toBe(8 * minute);
    expect(awareness.observations.$player.threat).toBeUndefined();
    expect(awareness.maneuver.type).toBe('ordinary');
  });

  it('notices a player walking past without a POI click, with the same result for small steps', () => {
    function run(slice: number) {
      const a = unit(800, { reputation: -100, groupReactionRules: { avoid: { max: 100 } } });
      const { awareness } = a.group;
      awareness.observations.$player = seen(650, 'neutral', 'neutral');
      const sim = scene(a, 650);
      sim.partyActivity = { type: 'point', position: { x: 1400, y: 800 } };
      configureGameRng({ mode: 'seeded', seed: 1 });
      for (let i = 0; i < 200 && !awareness.observations.$player.threat; i++)
        stepRegion(sim, slice);
      expect(awareness.maneuver.type).toBe('flee');
      expect(sim.currentTime).toBeCloseTo(0.5 * minute);
      expect(sim.partyPosition.x).toBeCloseTo(700);
      expect(sim.partyActivity?.type).toBe('point');
      return gameRng();
    }
    expect(run(1)).toBe(run(0.007));
  });

  it('keeps the active contract while remembering the reaction to a nearby player', () => {
    configureGameRng({ mode: 'seeded', seed: 13 });
    const guard = unit(760, {
      faction: 'mercenaryGuards',
      employerFactionId: 'traders',
      longTermGoal: { type: 'escort', escortTargetId: 'caravan', followDistance: 74 },
      reputation: -100,
      scout: sight,
    });
    const sim = scene(guard, 780);
    sim.pois.caravan = unit(600, { faction: 'traders' });
    sim.pois.raider = hunt(600, 'caravan');
    sim.playerProfile.fighterPower = 8;
    sim.currentTime = 4.99 * minute;
    advance(sim, 0.1);
    const { awareness } = guard.group;
    expect(awareness.observations.$player).toMatchObject({
      action: 'neutral',
      chaseResponse: 'flee',
      threat: 'proximity',
    });
    expect(awareness.maneuver).toMatchObject({
      type: 'assist',
      battleId: battleKey(sim.activeBattles[0]),
      order: { type: 'escort', side: 0 },
    });
  });

  it('reacts to a stationary player on the route', () => {
    const npc = unit(800, {
      baseWalkSpeed: 30,
      reputation: -100,
      groupReactionRules: { avoid: { max: 100 } },
      longTermGoal: { type: 'wander', waypoint: { x: 400, y: 800 } },
    });
    const { awareness } = npc.group;
    awareness.observations.$player = seen(690, 'neutral', 'neutral');
    const sim = scene(npc, 690);
    configureGameRng({ mode: 'seeded', seed: 8 });
    const expected = 10 / groupSpeed(npc);
    expect(stepRegion(sim, 1).minutes).toBeCloseTo(expected);
    expect(awareness.maneuver.type).toBe('flee');
  });

  it('lets a stationary observer flee from the player', () => {
    const fixed = unit(800, { scout: sight });
    fixed.group.awareness.observations.$player = seen(780);
    const stationary = scene(fixed, 780);
    advanceGroupAwareness(stationary, 2, 2 * minute, { player: stationary });
    expect(fixed.group.awareness.observations.$player.threat).toBe('proximity');
    expect(fixed.group.awareness.maneuver.type).toBe('flee');
  });

  it.each(['lost', 'truce', 'unseen'])('does not give away a %s player', (kind) => {
    const npc = unit(800, { scout: { ...sight, scouting: 0 } });
    const { awareness } = npc.group;
    const sim = scene(npc, 650);
    sim.travelMode = 'stealth';
    sim.partyActivity = { type: 'point', position: { x: 1200, y: 800 } };
    if (kind !== 'unseen') awareness.observations.$player = seen(650);
    if (kind === 'truce') awareness.observations.$player.ignoreUntil = 10 * minute;
    configureGameRng({ mode: 'seeded', seed: 812 });
    advanceGroupAwareness(sim, 2, 2 * minute, { player: sim });
    stepRegion(sim, 1);
    expect(awareness.maneuver.type).toBe('ordinary');
    expect(awareness.observations.$player?.threat).toBeUndefined();
  });
});
