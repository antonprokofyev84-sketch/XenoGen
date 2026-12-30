import { afterEach, assert, beforeEach, describe, expect, it } from 'vitest';

import { ESCORT_TEMPLATES } from '@/data/initial/fixtures/escort.fixture';
import { VALLEY_SOUTH_GATE } from '@/data/initial/fixtures/regions.fixture';
import {
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
  NPC_PACE_SPEED,
  REGION_BATTLE_RULES,
  REGION_EXACT_CATCH_UP_MINUTES,
} from '@/data/region.rules';
import { battleKey } from '@/systems/region/battleParticipants';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { advanceGroupAwareness } from '@/systems/region/groupAwareness';
import { battleContact, startGroupBattles } from '@/systems/region/groupContacts';
import { createGroupGoal } from '@/systems/region/groupGoal';
import { fleeBattle, threatPositions } from '@/systems/region/groupManeuver';
import { regionPoiPresentation } from '@/systems/region/groupPresentation';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { planGroupStep } from '@/systems/region/groupStep';
import { regionDistance } from '@/systems/region/movement';
import {
  advanceClosed,
  createTestGroup,
  testObservation,
  testRegionSnapshot,
} from '@/systems/region/testGroup';
import { advance as advanceOnMap, snapshot } from '@/systems/region/testGroupContact';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { RegionPoi } from '@/types/region.types';

const size = { width: 1600, height: 1600 };
const escort = ESCORT_TEMPLATES.fixturePatrol.movement;
const speed = 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE;

function party(x: number, faction = 'independents') {
  return {
    position: { x, y: 800 },
    discoveryState: 'revealed',
    discoveryDifficulty: 0,
    lifetimeDaysLeft: null,
    templateId: 'fixtureCaravan',
    ...createTestGroup({ faction }),
  } satisfies RegionPoi;
}

function guard(x: number, faction = 'independents') {
  const poi = party(x, faction);
  poi.group.longTermGoal = createGroupGoal({ ...escort, escortTargetId: 'b' });
  return poi;
}

function mercenaries(x: number) {
  const poi = guard(x, 'mercenarys');
  poi.group = { ...poi.group, employerFactionId: 'independents' };
  return poi;
}

function pursue(poi: ReturnType<typeof party>, id: string, target: RegionPoi, time = 0) {
  const { awareness } = poi.group;
  awareness.observations[id] = testObservation(target.position, scriptedDecision('aggressive'), {
    time,
  });
  awareness.maneuver = { type: 'pursue', targetId: id, task: 'moveToLastKnown' };
}

function raid() {
  const a = party(600);
  const b = party(600);
  const c = guard(680);
  const d = mercenaries(800);
  const bait = party(1300);
  pursue(a, 'b', b);
  pursue(d, 'bait', bait);
  const sim = testRegionSnapshot({ a, b, c, d, bait }, size, 0);
  return { a, b, c, d, sim };
}

beforeEach(() => configureGameRng({ mode: 'seeded', seed: 13 }));
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Known caravan strength', () => {
  function convoy() {
    const a = party(500, 'raiders');
    a.group.scout = { perception: 180, scouting: 100 };
    // В одиночку рейдер нападает на одного бойца, но не на двух.
    a.group.groupReactionRules = { attack: { max: 100, from: 35, slope: 10 } };
    const b = party(600, 'traders');
    const c = guard(680);
    const sim = snapshot({ a, b, c });
    sim.currentTime = 5 * 60_000;
    return { a, b, c, sim };
  }

  it.each([
    ['hidden', 'attack'],
    ['at 80', 'neutral'],
    ['past 80', 'attack'],
    ['held', 'attack'],
    ['another battle', 'attack'],
    ['another caravan', 'attack'],
    ['fleeing', 'attack'],
  ])('uses the available guard once for the target it escorts (%s)', (kind, expected) => {
    const { a, b, c, sim } = convoy();
    if (kind === 'hidden') c.discoveryDifficulty = 1000;
    if (kind === 'past 80') c.position.x += 0.001;
    if (kind === 'another caravan') {
      sim.pois.other = party(600);
      c.group.longTermGoal = createGroupGoal({ ...escort, escortTargetId: 'other' });
    }
    if (kind === 'fleeing') c.group.awareness.maneuver = { type: 'flee', task: 'evade' };
    if (kind === 'another battle') {
      sim.pois.d = party(680);
      startGroupBattles(sim.pois, sim.activeBattles, [battleContact('d', 'c')], 0);
      a.group.awareness.observations.c = testObservation(c.position, scriptedDecision('neutral'));
    }
    advanceGroupAwareness(sim, 5, sim.currentTime, {
      heldPoiId: kind === 'held' ? 'c' : undefined,
    });
    expect(a.group.awareness.observations.b).toMatchObject({
      intent: 'hostile',
      action: expected,
      lastKnownComposition: { headcount: b.group.headcount, fighterPower: 1 },
    });
    if (kind === 'at 80') {
      // Два обнаружения, два намерения и два действия, без разведки ради оценки охраны.
      const next = createSeededRng(13);
      for (let i = 0; i < 6; i++) next();
      expect(gameRng()).toBe(next());
    }
  });

  it.each([false, true])(
    'uses remembered position and strength until a fresh sighting (visible=%s)',
    (visible) => {
      const { a, b, c, sim } = convoy();
      b.discoveryDifficulty = 1000;
      advanceGroupAwareness(sim, 5, sim.currentTime);
      c.position.x = 790;
      c.group.headcount = 4;
      c.discoveryDifficulty = visible ? 0 : 1000;
      b.discoveryDifficulty = 0;
      advanceGroupAwareness(sim, 5, 10 * 60_000);
      expect(a.group.awareness.observations.b.action).toBe(visible ? 'attack' : 'neutral');
    },
  );

  it('counts the fresh and remembered guard only once', () => {
    const { a, b, sim } = convoy();
    a.group.headcount = 2;
    b.discoveryDifficulty = 1000;
    advanceGroupAwareness(sim, 5, sim.currentTime);
    b.discoveryDifficulty = 0;
    advanceGroupAwareness(sim, 5, 10 * 60_000);
    expect(a.group.awareness.observations.b.action).toBe('attack');
  });

  it.each([
    ['map', 58, 'neutral'],
    ['map', 60, 'attack'],
    ['map', 62, 'attack'],
    ['background', 58, 'neutral'],
    ['background', 60, 'attack'],
    ['background', 62, 'attack'],
    ['long absence', 58, 'neutral'],
    ['long absence', 60, 'attack'],
    ['long absence', 62, 'attack'],
  ] as const)(
    'reassesses a surviving caravan (%s, guard last seen %i minutes ago)',
    (mode, age, action) => {
      configureGameRng({ mode: 'seeded', seed: 3 });
      const { a, b, c, sim } = convoy();
      const attacker = party(600, 'raiders');
      sim.pois.attacker = attacker;
      // При долгом отсутствии бой начинается за две минуты до конца точного расчёта.
      const { tickMinutes } = REGION_BATTLE_RULES;
      sim.currentTime = (REGION_EXACT_CATCH_UP_MINUTES - 2) * 60_000;
      // На границе суток бою всего две минуты. Оба режима ждут следующей отметки.
      const minutes = 2 + tickMinutes;
      const end = sim.currentTime + minutes * 60_000;
      pursue(attacker, 'b', b, sim.currentTime);
      pursue(a, 'b', b, sim.currentTime);
      const { awareness } = a.group;
      awareness.observations.c = testObservation(c.position, scriptedDecision('neutral'), {
        time: end - age * 60_000,
      });
      planGroupStep(sim).finish(0);
      expect(awareness.maneuver.type).toBe('waitForBattle');

      if (mode === 'map') advanceOnMap(sim, minutes);
      else {
        sim.currentTime = end;
        catchUpGroups(sim, minutes, undefined, mode === 'long absence' ? 0 : undefined);
      }

      expect(sim.activeBattles).toHaveLength(0);
      expect(sim.pois.b).toBeDefined();
      expect(sim.pois.c).toBeDefined();
      expect(awareness.observations.b).toMatchObject({
        intent: 'hostile',
        action,
        lastSeenAt: end,
      });
    },
  );
});

describe('Escort orders', () => {
  it('recalls a fleeing mercenary to duty while a fleeing local guard keeps escaping', () => {
    const { sim, c, d } = raid();
    for (const poi of [c, d]) poi.group.awareness.maneuver = { type: 'flee', task: 'evade' };
    planGroupStep(sim).finish(0);
    expect(c.group.awareness.maneuver.type).toBe('flee');
    expect(d.group.awareness.maneuver).toMatchObject({
      type: 'assist',
      order: { type: 'escort', side: 1 },
    });
    expect(sim.activeBattles[0].sides[1]).toHaveLength(1);
    const next = createSeededRng(13);
    next(); // Единственный бросок при контакте — преимущество боя.
    expect(gameRng()).toBe(next());
  });

  it.each([false, true])(
    'protects against mutual pursuit but not the caravan’s own attack (mutual=%s)',
    (mutual) => {
      const { sim, b, a } = raid();
      if (!mutual) a.group.awareness.maneuver = { type: 'ordinary' };
      pursue(b, 'a', a);
      planGroupStep(sim).finish(0);
      const [battle] = sim.activeBattles;
      expect(battle.initiatorId).toBe(mutual ? null : 'b');
      expect(battle.sides[1]).toHaveLength(mutual ? 2 : 1);
    },
  );

  it('allows a waiting mercenary to discover its duty beyond 200', () => {
    const { sim, d, a } = raid();
    d.position.x = 805;
    d.group.scout = { perception: 120, scouting: 1000 };
    pursue(d, 'a', a);
    sim.currentTime = 4.5 * 60_000;
    planGroupStep(sim).finish(0);
    expect(d.group.awareness.maneuver.type).toBe('waitForBattle');
    advanceClosed(sim, 0.5);
    expect(d.group.awareness.maneuver).toMatchObject({
      type: 'assist',
      order: { type: 'escort', side: 1 },
    });
  });

  it('leaves a guard in conversation out of scouting and protection until released', () => {
    const { sim, d } = raid();
    d.group.scout = { perception: 320, scouting: 100 };
    sim.currentTime = 4.5 * 60_000;
    const before = structuredClone(d.group.awareness);
    advanceClosed(sim, 0.5, 'd');
    expect(d.group.awareness).toEqual(before);
    expect(sim.activeBattles[0].consideredBy.d).toBeUndefined();
    advanceClosed(sim, 0.1);
    expect(d.group.awareness.maneuver).toMatchObject({
      type: 'assist',
      order: { type: 'escort', side: 1 },
    });
  });

  it('lets mercenaries intercept the employer’s enemy while peaceful guards keep patrolling', () => {
    const b = party(600);
    const c = mercenaries(650);
    const d = guard(650);
    const enemy = party(801);
    enemy.group.faction = 'raiders';
    for (const { group } of [c, d]) {
      group.fighterPower = 2;
      group.scout = { perception: 120, scouting: 1000 };
    }
    const sim = testRegionSnapshot({ b, c, d, enemy }, size, 6 * 60_000);
    advanceGroupAwareness(sim, 5, 5 * 60_000);
    expect(c.group.awareness.observations.enemy.action).toBe('attack');
    expect(d.group.awareness.observations.enemy.action).toBe('neutral');
    expect(c.group.awareness.maneuver.type).toBe('ordinary');
    enemy.position.x = 800;
    advanceGroupAwareness(sim, 1, 6 * 60_000);
    expect(c.group.awareness.maneuver).toMatchObject({ type: 'pursue', targetId: 'enemy' });
    expect(d.group.awareness.maneuver.type).toBe('ordinary');
    advanceClosed(sim, 10);
    expect(sim.activeBattles[0]).toMatchObject({ initiatorId: 'c', pair: ['c', 'enemy'] });
    expect(b.group.awareness.maneuver.type).toBe('ordinary');
  });

  it('resumes the same chase beyond the signal radius on reaching the last sighting', () => {
    const b = party(600);
    const c = guard(790);
    c.group.scout = { perception: 120, scouting: 1000 };
    const { awareness } = c.group;
    awareness.observations.$player = {
      ...testObservation(c.position, { intent: 'hostile', action: 'attack' }),
      lostSight: true,
    };
    awareness.maneuver = { type: 'pursue', targetId: '$player', task: 'moveToLastKnown' };
    const sim = snapshot({ b, c });
    sim.partyPosition = { x: 875, y: 800 };
    advanceOnMap(sim, 0.1);
    expect(awareness.observations.$player.lastKnownPosition).toEqual(sim.partyPosition);
    expect(awareness.observations.$player.lostSight).toBeUndefined();
    expect(awareness.maneuver).toEqual({
      type: 'pursue',
      targetId: '$player',
      task: 'moveToLastKnown',
    });
    expect(c.position.x).toBeCloseTo(790 + 0.1 * speed * NPC_PACE_SPEED.run);
    const expected = createSeededRng(13);
    expected(); // Только проверка видимости без переброса реакции и случайной точки поиска.
    expect(gameRng()).toBe(expected());
  });

  it('joins at the support boundary and recalls a pursuing mercenary at the signal boundary', () => {
    const { sim, d } = raid();
    const step = planGroupStep(sim);
    expect(step.minutes).toBe(0);
    step.finish(0);
    const [battle] = sim.activeBattles;
    expect(battle.sides[1].map(({ poiId }) => poiId)).toEqual(['b', 'c']);
    expect(battle.consideredBy.d).toBe(true);
    expect(d.group.awareness.maneuver).toMatchObject({
      type: 'assist',
      battleId: battleKey(battle),
      order: { type: 'escort', side: 1 },
    });
    advanceClosed(sim, 1);
    expect(d.position.x).toBeCloseTo(800 - speed * NPC_PACE_SPEED.run);
    expect(d.group.stamina).toBeCloseTo(99);
    expect(battle.startedAt).toBe(0);
  });

  it('adds a late guard on the defending side even when it sorts first', () => {
    const b = party(600);
    const c = guard(710);
    const z = party(600);
    pursue(z, 'b', b);
    const sim = testRegionSnapshot({ z, b, c }, size, 0);
    advanceClosed(sim, 3);
    expect(sim.activeBattles[0].sides[0].map(({ poiId }) => poiId)).toEqual(['b', 'c']);
    expect(sim.activeBattles[0].startedAt).toBe(0);
  });

  it.each([0, 1])('reaches the support boundary %i ms after the first volley', (delay) => {
    configureGameRng({ mode: 'seeded', seed: 816 });
    const b = party(600);
    const c = guard(680 + speed * NPC_PACE_SPEED.run * (5 + delay / 60_000));
    const a = party(600);
    pursue(a, 'b', b);
    const sim = testRegionSnapshot({ a, b, c }, size, 0);
    advanceClosed(sim, 5);
    expect(sim.activeBattles).toEqual([]);
    expect(['a', 'b'].filter((id) => sim.pois[id])).toEqual(delay === 0 ? ['b'] : ['a']);
  });

  it('keeps the pursuit outside the signal until returning into range', () => {
    const { sim, d } = raid();
    d.position.x = 801;
    advanceClosed(sim, 1);
    expect(d.group.awareness.maneuver.type).toBe('pursue');
    expect(d.position.x).toBeGreaterThan(801);
    d.group.awareness.maneuver = { type: 'ordinary' };
    advanceClosed(sim, 2);
    // Восстановление после погони замедляет возвращение к границе сигнала.
    expect(d.position.x).toBeGreaterThan(800);
    advanceClosed(sim, 1);
    expect(d.group.awareness.maneuver.type).toBe('assist');
  });

  it('leaves a guard in its own simultaneous battle and excludes a held speaker', () => {
    const { sim, c, d } = raid();
    const other = party(680);
    pursue(other, 'c', c);
    sim.pois.other = other;
    advanceClosed(sim, 0.5, 'd');
    expect(sim.activeBattles.map(({ sides }) => sides.flat().map(({ poiId }) => poiId))).toEqual([
      ['a', 'b'],
      ['c', 'other'],
    ]);
    expect(d.position.x).toBe(800);
    advanceClosed(sim, 0.1);
    expect(d.group.awareness.maneuver.type).toBe('assist');
  });

  it('breaks off a distant approach when the caravan dies while the close guard keeps fighting', () => {
    configureGameRng({ mode: 'seeded', seed: 5 });
    const { sim, a, c, d } = raid();
    a.group.fighterPower = 1.5;
    const waiting = party(880, 'raiders');
    sim.pois.waiting = waiting;
    pursue(waiting, 'b', sim.pois.b);
    advanceClosed(sim, 5);
    expect(sim.defeatedPoiIds).toEqual(['b']);
    expect(waiting.group.awareness.maneuver.type).toBe('ordinary');
    expect(sim.pois.b).toBeUndefined();
    expect(sim.activeBattles[0].sides[1].map(({ poiId }) => poiId)).toEqual(['c']);
    expect(c.group.longTermGoal).toEqual({ type: 'wander' });
    expect(d.group.longTermGoal).toEqual({
      type: 'route',
      stops: [],
      finish: { type: 'point', position: VALLEY_SOUTH_GATE },
    });
    expect(d.group.employerFactionId).toBe('independents');
    expect(d.group.awareness.maneuver.type).toBe('ordinary');
  });

  it('finishes the current battle before taking the exit after the employer dies', () => {
    configureGameRng({ mode: 'seeded', seed: 5 });
    const { sim, a } = raid();
    a.group.fighterPower = 1.5;
    const hired = mercenaries(680);
    sim.pois.c = hired;
    advanceClosed(sim, 5);
    expect(sim.pois.b).toBeUndefined();
    expect(sim.activeBattles[0].sides[1].map(({ poiId }) => poiId)).toEqual(['c']);
    expect(hired.group.longTermGoal).toEqual({
      type: 'route',
      stops: [],
      finish: { type: 'point', position: VALLEY_SOUTH_GATE },
    });
    const position = { ...hired.position };
    advanceClosed(sim, 1);
    expect(hired.position).toEqual(position);
  });

  it('does not give a caravan in conversation an escape order when a guard is attacked', () => {
    const a = party(600);
    const b = party(675);
    const c = guard(600);
    const d = guard(625);
    pursue(a, 'c', c);
    const sim = testRegionSnapshot({ a, b, c, d }, size, 0);
    advanceClosed(sim, 1, 'b');
    expect(sim.activeBattles).toHaveLength(1);
    expect(b.group.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(b.group.awareness.observations).toEqual({});
    expect(d.group.longTermGoal).not.toHaveProperty('returning');
  });

  it('lets a stationary caravan flee on its guard’s alarm', () => {
    const a = party(600);
    const b = party(675);
    b.group.longTermGoal = { type: 'stationary' };
    const c = guard(600);
    const d = guard(625);
    pursue(a, 'c', c);
    const sim = testRegionSnapshot({ a, b, c, d }, size, 0);
    advanceClosed(sim, 0.1);
    expect(b.group.awareness.battleAlarms?.a.position).toEqual(sim.activeBattles[0].position);
    expect(b.group.awareness.maneuver.type).toBe('flee');
    expect(b.position.x).toBeGreaterThan(675);
  });

  it('keeps the first encounter when a guard calls for help and the raider is seen again', () => {
    configureGameRng({ mode: 'seeded', seed: 22 });
    const caravan = party(690, 'traders');
    caravan.group.scout = { perception: 250, scouting: 100 };
    const raider = party(600, 'raiders');
    raider.group.headcount = 10;
    raider.group.fighterPower = 2;
    const escort = guard(600);
    const sim = testRegionSnapshot({ b: caravan, raider, guard: escort }, size, 5 * 60_000);
    pursue(raider, 'guard', escort);
    advanceGroupAwareness(sim, 5, sim.currentTime);
    const { awareness } = caravan.group;
    assert(awareness.observations.raider.action === 'neutral');
    awareness.observations.raider.chaseResponse = 'stay';
    const first = structuredClone(awareness.observations.raider);
    expect(first).toMatchObject({
      intent: 'hostile',
      action: 'neutral',
      lastKnownComposition: { headcount: 10, fighterPower: 2 },
    });

    planGroupStep(sim).finish(0);
    expect(sim.activeBattles).toHaveLength(1);
    expect(awareness.maneuver.type).toBe('flee');
    expect(awareness.observations.raider).toEqual(first);
    expect(awareness.battleAlarms?.raider.until).toBe(sim.currentTime + 3 * 60_000);
    advanceClosed(sim, 5.1);
    expect(sim.activeBattles).toHaveLength(0);
    expect(awareness.maneuver.type).toBe('ordinary');
    advanceClosed(sim, 2);
    expect(raider.group.awareness.maneuver.type).toBe('ordinary');
    expect(awareness.observations.raider.lastSeenAt).toBeGreaterThan(first.lastSeenAt);
    expect(awareness.observations.raider.chaseResponse).toBe('stay');
    expect(awareness.maneuver.type).toBe('ordinary');
  });

  it('sends the caravan and second guard away from an attack on the first guard', () => {
    const a = party(600);
    const b = party(675);
    const c = guard(600);
    const d = guard(625);
    pursue(a, 'c', c);
    const sim = testRegionSnapshot({ a, b, c, d }, size, 0);
    advanceClosed(sim, 2);
    expect(sim.activeBattles[0].sides.flat().map(({ poiId }) => poiId)).toEqual(['a', 'c']);
    expect(b.group.awareness.maneuver.type).toBe('flee');
    expect(b.group.awareness.observations).toEqual({});
    expect(b.group.awareness.battleAlarms?.a.position).toEqual(sim.activeBattles[0].position);
    expect(b.position.x).toBeGreaterThan(675);
    expect(d.position.x).toBeGreaterThan(625);
    expect(d.group.awareness.maneuver.type).toBe('ordinary');
    expect(d.group.longTermGoal).toMatchObject({ type: 'escort', returning: true });
  });

  it('expires alarms independently and rolls a real first encounter after hearing a fight', () => {
    const caravan = party(800, 'traders');
    const a = party(710, 'raiders');
    const b = party(905, 'raiders');
    const sim = testRegionSnapshot({ caravan, a, b }, size, 0);
    const { awareness } = caravan.group;
    fleeBattle(caravan.group, 'a', a.position, 0);
    advanceClosed(sim, 1);
    fleeBattle(caravan.group, 'b', b.position, sim.currentTime);
    expect(threatPositions(awareness, sim.currentTime)).toEqual([a.position, b.position]);
    advanceClosed(sim, 2);
    expect(threatPositions(awareness, sim.currentTime)).toEqual([b.position]);
    expect(awareness.maneuver).toMatchObject({ type: 'flee', task: 'evade' });
    expect(awareness.observations).toEqual({});
    caravan.group.scout = { perception: 250, scouting: 100 };
    advanceClosed(sim, 2);
    expect(awareness.battleAlarms).toBeUndefined();
    expect(awareness.observations.a.intent).toBe('hostile');
    expect(awareness.observations.b.lastKnownComposition).toEqual({
      headcount: 1,
      fighterPower: 1,
    });
  });

  it('can defend the fleeing caravan only after winning its own fight', () => {
    const a = party(600);
    const b = party(650);
    const c = guard(600);
    const d = guard(650);
    c.group.headcount = 25;
    b.group.headcount = 10;
    pursue(a, 'c', c);
    const sim = testRegionSnapshot({ a, b, c, d }, size, 0);
    advanceClosed(sim, 1);
    expect(b.position.x).toBeGreaterThan(650);
    const raiders = party(b.position.x);
    raiders.group.headcount = 10;
    sim.pois.raiders = raiders;
    pursue(raiders, 'b', b);
    advanceClosed(sim, 4);
    expect(sim.activeBattles).toHaveLength(1);
    const battle = sim.activeBattles[0];
    expect(battle.sides[0].map(({ poiId }) => poiId)).toEqual(['b', 'd']);
    advanceClosed(sim, 0.1);
    expect(battle.sides[0].map(({ poiId }) => poiId)).toEqual(['b', 'd', 'c']);
    expect(battle.startedAt).toBe(60_000);
  });

  it('does not warn a caravan outside the signal and lets the survivor catch up', () => {
    const a = party(600);
    const b = party(820);
    const c = guard(600);
    c.group.fighterPower = 10;
    c.group.headcount = 8;
    pursue(a, 'c', c);
    const sim = testRegionSnapshot({ a, b, c }, size, 0);
    advanceClosed(sim, 40);
    expect(sim.activeBattles).toEqual([]);
    expect(b.position.x).toBe(820);
    expect(regionDistance(c.position, b.position)).toBeLessThanOrEqual(escort.followDistance);
    expect(c.group.longTermGoal).not.toHaveProperty('returning');
    const afterReturn = { ...c.position };
    advanceClosed(sim, 1);
    expect(c.position).not.toEqual(afterReturn);
  });
});

describe('Escort travel', () => {
  const day = REGION_EXACT_CATCH_UP_MINUTES * 60_000;

  it.each(['pursue', 'waitForBattle'] as const)(
    'keeps %s when the caravan leaves and the guard inherits its finish',
    (task) => {
      const b = party(600);
      const finish = { type: 'point', position: b.position } as const;
      b.group.longTermGoal = { type: 'route', stops: [], finish };
      const c = guard(650);
      const target = party(750, 'raiders');
      const sim = snapshot({ b, c, target, other: party(750) });
      pursue(c, 'target', target);
      if (task === 'waitForBattle') {
        startGroupBattles(sim.pois, sim.activeBattles, [battleContact('other', 'target')], 0);
      }
      const { awareness } = c.group;
      expect(awareness.maneuver.type).toBe(task);
      const before = structuredClone(awareness);
      planGroupStep(sim).finish(0);
      expect(sim.departedPoiIds).toEqual(['b']);
      expect(c.group.longTermGoal).toEqual({ type: 'route', stops: [], finish });
      expect(awareness).toEqual(before);
    },
  );

  function caravanAtStop() {
    const b = party(600);
    b.group.longTermGoal = {
      type: 'route',
      stops: [
        {
          target: { type: 'poi', poiId: 'site', position: { ...b.position } },
          durationMinutes: 10,
        },
      ],
      finish: { type: 'point', position: { x: 1500, y: 800 } },
    };
    const site: RegionPoi = {
      templateId: 'fixtureHub',
      position: { x: 668, y: 800 },
      discoveryState: 'revealed',
      discoveryDifficulty: 0,
      lifetimeDaysLeft: null,
    };
    return { b, site };
  }

  it.each([5, 100])(
    'uses the position reached before the employer dies and leaves once (%i minutes past the day)',
    (minutes) => {
      configureGameRng({ mode: 'seeded', seed: 3 });
      const a = party(600, 'raiders');
      const b = party(600);
      const c = mercenaries(840);
      const d = guard(840);
      d.group.longTermGoal = { type: 'escort', escortTargetId: 'c', followDistance: 0 };
      const sim = testRegionSnapshot({ a, b, c, d }, size, day + minutes * 60_000);
      startGroupBattles(sim.pois, sim.activeBattles, [battleContact('a', 'b')], day);
      // В начале ближе восточный выход. До первого залпа охрана успевает перейти
      // на сторону южных ворот, но не успевает выбрать случайную точку обхода.
      catchUpGroups(sim, minutes, undefined, 0);
      expect(sim.pois.b).toBeUndefined();
      expect(sim.activeBattles).toEqual([]);
      expect(c.group.employerFactionId).toBe('independents');
      expect(c.group.longTermGoal).toEqual({
        type: 'route',
        stops: [],
        finish: { type: 'point', position: VALLEY_SOUTH_GATE },
      });
      if (minutes === 5) {
        expect(c.position.x).toBeCloseTo(840 - 5 * speed);
        expect(sim.departedPoiIds).toEqual([]);
      } else {
        expect(sim.pois.c).toBeUndefined();
        expect(sim.pois.d).toBeUndefined();
        expect(sim.departedPoiIds).toEqual(['c', 'd']);
      }
    },
  );

  it('resumes patrol only after reaching a free caravan during the approximate remainder', () => {
    const b = party(600);
    const c = guard(700);
    c.group.longTermGoal = {
      type: 'escort',
      escortTargetId: 'b',
      followDistance: 50,
      returning: true,
    };
    const sim = testRegionSnapshot({ b, c }, size, day + 6 * 60_000);
    catchUpGroups(sim, 6, undefined, 0);
    expect(regionDistance(c.position, b.position)).toBeLessThanOrEqual(50);
    expect(c.group.longTermGoal).not.toHaveProperty('returning');
  });

  it.each([-1, 0, 60_000])(
    'finishes a return at follow distance during a long stop (offset %i ms)',
    (offset) => {
      const { b, site } = caravanAtStop();
      const c = guard(600 + escort.followDistance + 2 * speed * NPC_PACE_SPEED.run);
      c.group.stamina = 0;
      c.group.longTermGoal = {
        type: 'escort',
        escortTargetId: 'b',
        followDistance: escort.followDistance,
        returning: true,
      };
      const elapsed = 2 * 60_000 + offset;
      const sim = testRegionSnapshot({ b, c, site }, size, day + elapsed);
      catchUpGroups(sim, elapsed / 60_000, undefined, 0);
      if (offset < 0) expect(c.group.longTermGoal.returning).toBe(true);
      else expect(c.group.longTermGoal).not.toHaveProperty('returning');
      expect(c.group.stamina).toBe(c.group.maxStamina);
    },
  );

  it.each([0, 1e-10, escort.followDistance])(
    'follows a caravan out of a stop after a day when initially at the post (radius %d)',
    (followDistance) => {
      const { b, site } = caravanAtStop();
      const c = guard(600);
      c.group.baseWalkSpeed = 32;
      c.group.longTermGoal = { type: 'escort', escortTargetId: 'b', followDistance };
      if (followDistance === escort.followDistance) {
        fleeBattle(b.group, 'raider', { x: 540, y: 800 }, day);
        c.group.longTermGoal.returning = true;
      }
      const sim = testRegionSnapshot({ b, c, site, raider: party(540) }, size, day + 50 * 60_000);
      catchUpGroups(sim, 50, undefined, 0);
      expect(b.position.x).toBeCloseTo(600 + 40 * speed);
      expect(c.group.longTermGoal).not.toHaveProperty('returning');
      expect(regionDistance(c.position, b.position)).toBeLessThanOrEqual(followDistance * 2 + 1);
    },
  );

  it('finishes a fixed leg before choosing a point around the new position of a moving group', () => {
    const b = party(600);
    b.group.longTermGoal = { type: 'wander', waypoint: { x: 1500, y: 800 } };
    const c = guard(550);
    const sim = testRegionSnapshot({ b, c }, size, 0);
    const start = { ...b.position };
    const origin = { ...c.position };
    const goal = c.group.longTermGoal;
    if (goal.type !== 'escort') throw new Error('Expected escort');
    advanceClosed(sim, 0.1);
    const first = goal.waypoint;
    if (!first) throw new Error('Expected the first patrol point');
    expect(regionDistance(first, start)).toBeLessThan(escort.followDistance);
    advanceClosed(sim, 1);
    expect(b.position).not.toEqual(start);
    expect(goal.waypoint).toEqual(first);
    advanceClosed(sim, regionDistance(origin, first) / speed - 1.1);
    expect(c.position).toEqual(first);
    const center = { ...b.position };
    advanceClosed(sim, 0.1);
    const second = goal.waypoint;
    if (!second) throw new Error('Expected the next patrol point');
    expect(second).not.toEqual(first);
    expect(regionDistance(second, center)).toBeLessThanOrEqual(escort.followDistance);
  });

  it('discards an outdated patrol point after a conversation and closes the gap', () => {
    const b = party(600);
    b.group.longTermGoal = { type: 'wander', waypoint: { x: 1500, y: 800 } };
    const c = guard(550);
    const sim = testRegionSnapshot({ b, c }, size, 0);
    advanceClosed(sim, 0.1);
    const goal = c.group.longTermGoal;
    if (goal.type !== 'escort') throw new Error('Expected escort');
    const original = goal.waypoint;
    advanceClosed(sim, 25, 'c');
    const center = { ...b.position };
    const gap = regionDistance(c.position, center);
    advanceClosed(sim, 0.1);
    const next = goal.waypoint;
    if (!next) throw new Error('Expected the guard to catch up');
    expect(next).not.toEqual(original);
    expect(regionDistance(next, center)).toBeCloseTo(escort.followDistance);
    expect(regionDistance(c.position, center)).toBeCloseTo(gap - speed * 0.1);
  });

  it('ignores the caravan and other escorts even with guaranteed flight and aggression', () => {
    const b = party(600);
    const c = guard(650);
    const d = guard(550);
    for (const poi of [b, c, d]) {
      poi.group.scout = { perception: 120, scouting: 1000 };
      poi.group.groupReactionRules = poi === b ? { avoid: { max: 100 } } : { attack: { max: 100 } };
    }
    advanceClosed(testRegionSnapshot({ b, c, d }, size, 0), 15);
    for (const poi of [b, c, d]) expect(poi.group.awareness.observations).toEqual({});
    expect(b.position.x).toBe(600);
  });

  it('interrupts a chase at the moving limit and does not let a fresh sighting restart it', () => {
    const b = party(600);
    b.group.longTermGoal = { type: 'wander', waypoint: { x: 0, y: 800 } };
    const c = guard(899);
    c.group.groupReactionRules = { attack: { max: 100 } };
    c.group.scout = { perception: 120, scouting: 1000 };
    const bait = party(1100);
    pursue(c, 'bait', bait);
    const sim = testRegionSnapshot({ b, c, bait }, size, 0);
    const step = planGroupStep(sim);
    expect(step.minutes).toBeCloseTo(1 / (speed * (1 + NPC_PACE_SPEED.run)));
    step.finish(step.minutes);
    sim.currentTime = step.minutes * 60_000;
    expect(c.position.x - b.position.x).toBeCloseTo(300);
    const { medallions } = regionPoiPresentation(sim);
    expect(medallions.find(({ id }) => id === 'c')?.hint).toBe('Returning to formation');
    advanceClosed(sim, 3);
    expect(c.group.awareness.observations.bait.lastSeenAt).toBeGreaterThan(0);
    expect(c.group.awareness.maneuver.type).toBe('ordinary');
    expect(c.position.x).toBeLessThan(899);
    // В момент возвращения в строй отряд переходит с бега на восстановление.
    const gap = regionDistance(c.position, b.position) - escort.followDistance;
    advanceClosed(sim, gap / (speed * (NPC_PACE_SPEED.run - 1)));
    expect(c.group.longTermGoal).not.toHaveProperty('returning');
    expect(regionDistance(c.position, b.position)).toBeCloseTo(escort.followDistance);
  });

  it('tracks a moving leader in stable ID order through two days of absence', () => {
    const b = party(600);
    b.group.longTermGoal = { type: 'wander' };
    const a = guard(800);
    a.group.baseWalkSpeed = 32;
    const first = testRegionSnapshot({ a, b }, size, 0);
    const second = structuredClone(testRegionSnapshot({ b, a }, size, 0));
    advanceClosed(first, 2880);
    configureGameRng({ mode: 'seeded', seed: 13 });
    advanceClosed(second, 2880);
    expect(second).toEqual(first);
    expect(regionDistance(a.position, b.position)).toBeLessThanOrEqual(50.00001);
    expect(a.group.longTermGoal).not.toHaveProperty('waypoint');
  });

  it('cannot cover more than its own travel budget after the first day', () => {
    const b = party(15000);
    const a = guard(0);
    const sim = testRegionSnapshot({ a, b }, { width: 16000, height: 1600 }, 0);
    advanceClosed(sim, 1441);
    expect(a.position.x).toBeCloseTo(1441 * speed);
  });
});
