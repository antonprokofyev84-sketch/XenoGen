import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ESCORT_TEMPLATES } from '@/data/initial/fixtures/escort.fixture';
import { ESCORT_RULES, REGION_POI_CONTACT_DISTANCE } from '@/data/region.rules';
import { createGroupActor } from '@/systems/region/actors';
import { battleKey, createParticipant } from '@/systems/region/battleParticipants';
import { observeBattles } from '@/systems/region/groupAssistance';
import { withdrawBattleGroup } from '@/systems/region/groupBattle';
import {
  battleContact,
  orderBattleAssist,
  startGroupBattles,
} from '@/systems/region/groupContacts';
import { createGroupGoal } from '@/systems/region/groupGoal';
import * as reactions from '@/systems/region/groupReaction';
import { intentChances, scriptedDecision } from '@/systems/region/groupReaction';
import {
  advanceClosed,
  createTestGroup,
  testObservation,
  testRegionSnapshot,
  testVolunteerOrder,
} from '@/systems/region/testGroup';
import { winChance } from '@/systems/region/winChance';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { RegionGroupSimulation } from '@/types/groupReaction.types';
import type { RegionBattle, RegionPoi } from '@/types/region.types';

const size = { width: 1600, height: 1600 };
const patrolScout = { perception: 180, scouting: 100 };
const escort = ESCORT_TEMPLATES.fixturePatrol.movement;
const seed = (value: number) => configureGameRng({ mode: 'seeded', seed: value });
beforeEach(() => seed(13));
afterEach(() => {
  vi.restoreAllMocks();
  configureGameRng({ mode: 'random' });
});

function party(
  x: number,
  faction = 'independents',
  options: Partial<RegionGroupSimulation> = { groupReactionRules: {} },
) {
  return {
    templateId: 'fixturePatrol',
    discoveryState: 'hidden',
    discoveryDifficulty: 1000,
    lifetimeDaysLeft: null,
    position: { x, y: 800 },
    ...createTestGroup({ faction, ...options }),
  } satisfies RegionPoi;
}

function scene(mutual = false, defenders = 1) {
  const a = party(600, 'raiders');
  const b = party(600);
  b.group.headcount = defenders;
  const patrol = party(680);
  const group = patrol.group;
  group.groupReactionRules = { help: { max: 100 } };
  group.scout = patrolScout;
  // Первый поиск в 00:05, первый залп в 00:10.
  const sim = testRegionSnapshot({ a, b, patrol }, size, 4.5 * 60_000);
  startGroupBattles(
    sim.pois,
    sim.activeBattles,
    [battleContact('a', 'b', mutual)],
    sim.currentTime,
  );
  return { a, b, patrol, group, sim, battle: sim.activeBattles[0] };
}

function activeOrder(group: RegionGroupSimulation, battle: RegionBattle) {
  const { maneuver } = group.awareness;
  if (maneuver.type === 'assist' && maneuver.battleId === battleKey(battle)) return maneuver.order;
}

describe('Volunteer intentions', () => {
  it('chooses each side in exactly 12.5% of encounters between two neutral factions', () => {
    const roll = vi.spyOn(reactions, 'rollIntent');
    const chances = intentChances(0);
    const outcomes = ['hostile', 'neutral', 'sympathetic'] as const;
    const probability = [0, 0];
    for (const first of outcomes) {
      for (const second of outcomes) {
        for (const confirmation of outcomes) {
          const { a, b, patrol, group, battle, sim } = scene();
          a.group.faction = 'traders';
          b.group.faction = 'scavengers';
          group.groupReactionRules = { attack: { max: 100 }, help: { max: 100 } };
          roll
            .mockReset()
            .mockReturnValueOnce(first)
            .mockReturnValueOnce(second)
            .mockReturnValueOnce(confirmation);
          observeBattles(sim, createGroupActor('patrol', patrol), group);
          const loneMotive = (first === 'neutral') !== (second === 'neutral');
          expect(roll).toHaveBeenCalledTimes(loneMotive ? 3 : 2);
          const order = activeOrder(group, battle);
          expect(battle.consideredBy.patrol).toBe(true);
          if (!order) continue;
          expect(order).toEqual({
            type: 'volunteer',
            side: order.side,
            intents: { a: first, b: second },
            pStart: 100,
          });
          // Там, где третий бросок не нужен, сумма его трёх весов равна единице.
          probability[order.side] +=
            (chances[first] * chances[second] * chances[confirmation]) / 100 ** 3;
        }
      }
    }
    expect(probability).toEqual([0.125, 0.125]);
  });

  it('confirms only the lone motive and keeps the neutral roll for the other group', () => {
    const { a, b, patrol, group, sim, battle } = scene();
    a.group.faction = 'beasts';
    b.group.faction = 'traders';
    const roll = vi
      .spyOn(reactions, 'rollIntent')
      .mockReturnValueOnce('neutral')
      .mockReturnValueOnce('sympathetic')
      .mockReturnValueOnce('sympathetic');
    observeBattles(sim, createGroupActor('patrol', patrol), group);
    expect(roll.mock.calls).toEqual([[-80], [0], [0]]);
    expect(activeOrder(group, battle)).toEqual({
      type: 'volunteer',
      side: 1,
      intents: { a: 'neutral', b: 'sympathetic' },
      pStart: 100,
    });
  });

  it.each(['hostile', 'neutral', null] as const)(
    'uses the known %s intention, independently of avoidance, and rolls only for strangers',
    (intent) => {
      const { a, b, patrol, group, sim, battle } = scene();
      a.group.faction = b.group.faction = 'traders';
      const known = testObservation(
        a.position,
        { action: 'avoid', intent },
        { time: sim.currentTime },
      );
      group.awareness.observations.a = { ...known };
      const roll = vi.spyOn(reactions, 'rollIntent').mockReturnValue('sympathetic');
      observeBattles(sim, createGroupActor('patrol', patrol), group);
      expect(roll.mock.calls).toEqual(intent === 'hostile' ? [[0]] : [[0], [0]]);
      expect(activeOrder(group, battle)).toMatchObject({
        side: 1,
        intents: { a: intent ?? 'neutral', b: 'sympathetic' },
      });
      expect(group.awareness.observations).toEqual({ a: known });
    },
  );
  it('keeps both observed intentions even if the single weak motive fails confirmation', () => {
    const { a, b, patrol, group, sim, battle } = scene();
    a.group.faction = b.group.faction = 'traders';
    const known = testObservation(a.position, scriptedDecision('neutral', 'neutral'), {
      time: sim.currentTime,
    });
    group.awareness.observations = { a: known, b: { ...known, intent: 'sympathetic' } };
    const roll = vi.spyOn(reactions, 'rollIntent').mockReturnValue('hostile');
    observeBattles(sim, createGroupActor('patrol', patrol), group);
    expect(roll.mock.calls).toEqual([[0]]);
    expect(activeOrder(group, battle)).toBeUndefined();
    expect(group.awareness.observations.b.intent).toBe('sympathetic');
    expect(battle.consideredBy.patrol).toBe(true);
  });

  it('rolls by group ID and uses the employer relation for each guard', () => {
    const { sim, a, b, patrol, battle, group } = scene();
    a.group.headcount = 4;
    const guard = party(600, 'mercenaryGuards');
    const escort = party(600, 'mercenarys');
    guard.group = { ...guard.group, employerFactionId: 'independents' };
    escort.group = { ...escort.group, employerFactionId: 'independents' };
    const ally = party(600);
    Object.assign(sim.pois, { guard, escort, ally });
    for (const id of ['escort', 'guard', 'ally'])
      battle.sides[1].push(createParticipant(id, sim.pois[id]));
    group.groupReactionRules = { help: { max: 100, from: 100 } };
    seed(13);
    const intents = vi.spyOn(reactions, 'rollIntent');
    observeBattles(sim, createGroupActor('patrol', patrol), group);
    expect(intents.mock.calls).toEqual([[-100], [100], [100], [100], [100]]);
    const order = activeOrder(group, battle);
    expect(order).toMatchObject({
      type: 'volunteer',
      side: 1,
      intents: {
        a: 'hostile',
        b: 'sympathetic',
        guard: 'sympathetic',
        escort: 'sympathetic',
        ally: 'sympathetic',
      },
    });
    const expected = winChance([b.group, escort.group, guard.group, ally.group, group], [a.group]);
    expect(order).toMatchObject({ pStart: expect.closeTo(expected, 10) });
  });

  it('uses the live participants after the original attacker leaves', () => {
    const { sim, a, b, battle, group, patrol } = scene();
    const enemy = party(600, 'raiders');
    enemy.group.headcount = 2;
    sim.pois.enemy = enemy;
    battle.sides[0].push(createParticipant('enemy', enemy));
    withdrawBattleGroup(sim.activeBattles, 'a', a.group.headcount, a.regionLevelOverrides);
    delete sim.pois.a;
    group.groupReactionRules = { help: { max: 100, from: 100 } };
    seed(13);
    observeBattles(sim, createGroupActor('patrol', patrol), group);
    expect(activeOrder(group, battle)).toMatchObject({
      type: 'volunteer',
      side: 1,
      pStart: expect.closeTo(winChance([b.group, group], [enemy.group]), 10),
    });
  });
});

describe('NPC discovery and battle decisions', () => {
  it.each([
    ['independents', 1],
    ['raiders', 0],
  ] as const)(
    'judges volunteers and defenders by their employers when hired by %s',
    (employerFactionId, side) => {
      const { sim, battle, patrol, b } = scene();
      expect(battle.consideredBy.patrol).toBeUndefined();
      b.group = { ...b.group, faction: 'mercenarys', employerFactionId: 'independents' };
      patrol.group = { ...patrol.group, faction: 'mercenarys', employerFactionId };
      advanceClosed(sim, 0.5);
      expect(activeOrder(patrol.group, battle)).toMatchObject({ type: 'volunteer', side });
    },
  );

  it('sends a peaceful patrol to the hidden battle, preserving player knowledge and volley time', () => {
    const { sim, battle, group } = scene();
    advanceClosed(sim, 0.4);
    expect(battle.consideredBy).toEqual({});
    advanceClosed(sim, 0.1);
    expect(group.awareness.maneuver).toMatchObject({
      type: 'assist',
      battleId: battleKey(battle),
      order: { type: 'volunteer', side: 1 },
    });
    advanceClosed(sim, 4);
    expect(battle.sides[1].map(({ poiId }) => poiId)).toEqual(['b', 'patrol']);
    expect(battle.discoveryState).toBe('hidden');
    expect(battle.startedAt).toBe(4.5 * 60_000);
    expect(battle.queues).toBeNull();
    for (const poi of Object.values(sim.pois)) expect(poi.discoveryState).toBe('hidden');
  });
  it('makes no assistance roll before successful detection even if the player sees the battle', () => {
    const { sim, battle, group } = scene();
    battle.discoveryState = 'revealed';
    group.scout = { ...patrolScout, scouting: 29 };
    seed(5);
    advanceClosed(sim, 0.5);
    expect(battle.consideredBy).toEqual({});
    const rng = createSeededRng(5);
    rng();
    expect(gameRng()).toBe(rng());
    group.scout = patrolScout;
    seed(102);
    advanceClosed(sim, 5);
    expect(activeOrder(group, battle)).toMatchObject({ type: 'volunteer', side: 1 });
  });
  it('ignores a static battlefield and an active battle outside detection range', () => {
    const { sim, battle, patrol } = scene();
    patrol.position.x = 1001;
    sim.pois.site = {
      ...patrol,
      group: undefined,
      templateId: 'battlefield',
      discoveryDifficulty: 0,
    };
    seed(7);
    advanceClosed(sim, 0.5);
    expect(battle.consideredBy).toEqual({});
    expect(gameRng()).toBe(createSeededRng(7)());
  });
  it('attacks a busy enemy even without a help window', () => {
    const { sim, group, battle } = scene();
    group.groupReactionRules = { attack: { max: 100 } };
    advanceClosed(sim, 0.5);
    expect(activeOrder(group, battle)).toMatchObject({ type: 'volunteer', side: 1, pStart: 100 });
    expect(group.awareness.maneuver.type).toBe('assist');
  });
  it('continues its task when refusing assistance even with a guaranteed avoid window', () => {
    const { sim, group, battle } = scene();
    group.groupReactionRules = { avoid: { max: 100 } };
    seed(5);
    advanceClosed(sim, 1);
    // Обнаружение, оба намерения и один бросок при нулевом шансе приказа.
    const rng = createSeededRng(5);
    for (let i = 0; i < 4; i++) rng();
    expect(gameRng()).toBe(rng());
    expect(battle.consideredBy.patrol).toBe(true);
    expect(group.awareness.maneuver.type).toBe('ordinary');
  });
  it('can support the attacker when neither side is defending in a mutual chase', () => {
    const { sim, group, battle } = scene(true);
    group.faction = 'raiders';
    advanceClosed(sim, 0.5);
    expect(battle.initiatorId).toBeNull();
    expect(activeOrder(group, battle)).toMatchObject({ type: 'volunteer', side: 0 });
  });
  it('checks both groups independently but vetoes fighting a close ally on either side', () => {
    const { sim, group, battle, a, b } = scene();
    a.group.faction = b.group.faction;
    const intents = vi.spyOn(reactions, 'rollIntent');
    advanceClosed(sim, 0.5);
    expect(intents.mock.calls).toEqual([[100], [100]]);
    expect(battle.consideredBy.patrol).toBe(true);
    expect(group.awareness.maneuver.type).toBe('ordinary');
  });
  it.each([740, 760])('picks the nearest eligible battle with an ID tie break at x=%i', (x) => {
    const { sim, group, battle } = scene();
    sim.pois.c = party(x);
    sim.pois.d = party(x, 'raiders');
    startGroupBattles(sim.pois, sim.activeBattles, [battleContact('d', 'c')], sim.currentTime);
    seed(13);
    advanceClosed(sim, 0.5);
    const nearest = x === 740 ? sim.activeBattles[1] : battle;
    expect(group.awareness.maneuver).toMatchObject({
      type: 'assist',
      battleId: battleKey(nearest),
    });
    const other = nearest === battle ? sim.activeBattles[1] : battle;
    expect(activeOrder(group, nearest)).toMatchObject({
      type: 'volunteer',
      side: x === 740 ? 0 : 1,
    });
    expect(other.consideredBy.patrol).toBe(true);
    // Два обнаружения, четыре намерения и два броска приказа даже при 100%.
    const rng = createSeededRng(13);
    for (let i = 0; i < 8; i++) rng();
    expect(gameRng()).toBe(rng());
  });
  it('evaluates battles in ID order and can send a patrol farther when the nearer roll fails', () => {
    const { sim, group, battle } = scene();
    sim.pois.c = party(740);
    sim.pois.d = party(740, 'raiders');
    startGroupBattles(sim.pois, sim.activeBattles, [battleContact('d', 'c')], sim.currentTime);
    group.groupReactionRules = { help: { max: 50 } };
    // Первый бой дальше, но его бросок 23,4% проходит. Второй получает 97,4%.
    seed(4);
    advanceClosed(sim, 0.5);
    expect(activeOrder(group, battle)).toMatchObject({ type: 'volunteer', side: 1, pStart: 50 });
    expect(sim.activeBattles[1].consideredBy.patrol).toBe(true);
    expect(group.awareness.maneuver).toMatchObject({ type: 'assist', battleId: battleKey(battle) });
  });
  it('preserves a refusal across ten further searches without consuming another roll', () => {
    const { sim, group, battle } = scene();
    group.groupReactionRules = { help: { max: 50 } };
    seed(10);
    advanceClosed(sim, 0.5);
    expect(battle.consideredBy.patrol).toBe(true);
    expect(activeOrder(group, battle)).toBeUndefined();
    const reference = structuredClone(sim);
    // scene создаёт patrol с группой. В эталоне отключаем поиск после первого решения.
    delete reference.pois.patrol.group!.scout;
    // С этим seed обе стороны промахиваются на протяжении десяти залпов.
    seed(336);
    advanceClosed(sim, 50);
    const next = gameRng();
    expect(sim.activeBattles).toHaveLength(1);
    expect(battle.consideredBy.patrol).toBe(true);
    seed(336);
    advanceClosed(reference, 50);
    expect(activeOrder(group, battle)).toBeUndefined();
    expect(sim.activeBattles).toEqual(reference.activeBattles);
    expect(gameRng()).toBe(next);
  });
  it.each([false, true])(
    'keeps helping under pursuit unless it chooses flight (evade=%s)',
    (evade) => {
      const { sim, group, battle, patrol } = scene();
      const enemy = party(800, 'raiders');
      enemy.discoveryDifficulty = 0;
      sim.pois.enemy = enemy;
      group.groupReactionRules = evade ? { avoid: { max: 100 } } : {};
      enemy.group.awareness.maneuver = {
        type: 'pursue',
        targetId: 'patrol',
        task: 'moveToLastKnown',
      };
      enemy.group.awareness.observations.patrol = {
        ...scriptedDecision('aggressive'),
        lastKnownComposition: { headcount: 1, fighterPower: 1 },
        lastKnownPosition: { ...patrol.position },
        priorityScore: 1,
        lastSeenAt: sim.currentTime,
        until: sim.currentTime + 3_600_000,
      };
      orderBattleAssist(sim, 'patrol', battle, testVolunteerOrder(1));
      advanceClosed(sim, 0.5);
      const record = group.awareness.observations.enemy;
      if (evade) expect(record.threat).toBe('pursuit');
      else expect(record.chaseResponse).toBe('stay');
      expect(group.awareness.maneuver.type).toBe(evade ? 'flee' : 'assist');
    },
  );

  it('cancels the approach when allies win before the patrol arrives', () => {
    const { sim, patrol, group, b } = scene(false, 15);
    patrol.position.x = 850;
    b.group.fighterPower = 100;
    advanceClosed(sim, 5.5);
    expect(sim.pois.b).toBeDefined();
    expect(sim.activeBattles).toEqual([]);
    expect(sim.defeatedPoiIds).toEqual(['a']);
    expect(group.awareness.maneuver.type).toBe('ordinary');
    expect(patrol.position.x).toBeLessThan(850);
    expect(patrol.position.x).toBeGreaterThan(600 + REGION_POI_CONTACT_DISTANCE);
  });
  it('excludes the held speaker until the next regular search after leaving', () => {
    const { sim, battle, group } = scene();
    advanceClosed(sim, 1, 'patrol');
    expect(battle.consideredBy).toEqual({});
    expect(group.awareness.maneuver.type).toBe('ordinary');
    seed(102);
    advanceClosed(sim, 4.4);
    expect(battle.consideredBy).toEqual({});
    advanceClosed(sim, 0.1);
    expect(activeOrder(group, battle)).toMatchObject({ type: 'volunteer', side: 1 });
  });
});

describe('Escort priority', () => {
  it.each([634, 652])(
    'cancels the other guard’s volunteer order when the first joins, second starts at x=%i',
    (x) => {
      seed(163);
      const guard = (pos: number, faction: string, employerFactionId?: string) =>
        party(pos, faction, {
          employerFactionId,
          headcount: 2,
          baseWalkSpeed: 32,
          scout: { perception: 45, scouting: 45 },
          longTermGoal: {
            type: 'escort',
            escortTargetId: 'caravan',
            followDistance: 74,
            waypoint: { x: pos + 2, y: 800 },
          },
        });
      const first = guard(634, 'independents');
      const second = guard(x, 'mercenarys', 'traders');
      const sim = testRegionSnapshot(
        {
          a: party(600, 'scavengers', { headcount: 2 }),
          b: party(600),
          caravan: party(660, 'traders'),
          second,
          first,
        },
        size,
        4.99 * 60_000,
      );
      const [battle] = startGroupBattles(
        sim.pois,
        sim.activeBattles,
        [battleContact('a', 'b')],
        sim.currentTime,
      );
      advanceClosed(sim, 0.01);

      expect(activeOrder(first.group, battle)).toMatchObject({ type: 'volunteer', side: 1 });
      expect(activeOrder(second.group, battle)).toMatchObject({ type: 'volunteer', side: 0 });
      // В одном случае оба дошли разом, в другом второй ещё в пути.
      advanceClosed(sim, 0.5);
      expect(battle.consideredBy.second).toBe(true);
      expect(second.group.awareness.maneuver.type).toBe('ordinary');
      advanceClosed(sim, 1.5);
      expect(battle.sides.map((side) => side.map((p) => p.poiId))).toEqual([['a'], ['b', 'first']]);
    },
  );

  it('does not call an escort when the protected group volunteers in another battle', () => {
    const { sim, battle } = scene();
    const guard = party(710, 'scavengers');
    guard.group.longTermGoal = createGroupGoal({ ...escort, escortTargetId: 'patrol' });
    sim.pois.guard = guard;
    advanceClosed(sim, 4.5);
    expect(battle.sides[1].map(({ poiId }) => poiId)).toEqual(['b', 'patrol']);
    expect(battle.consideredBy.patrol).toBe(true);
    expect(sim.pois.patrol.group?.awareness.maneuver.type).toBe('ordinary');
    expect(battle.consideredBy.guard).toBeUndefined();
    expect(guard.group.awareness.maneuver.type).toBe('ordinary');
  });

  it.each([
    {
      guard: 'b',
      escortTargetId: 'patrol',
      scenario: 'does not send a caravan to assist its own guard',
    },
    {
      guard: 'patrol',
      escortTargetId: 'a',
      scenario: 'never sends a guard to fight its own employer',
    },
  ] as const)('$scenario', ({ guard, escortTargetId }) => {
    const { sim, group, b, battle } = scene();
    const escortGroup = guard === 'patrol' ? group : b.group;
    escortGroup.longTermGoal = createGroupGoal({ ...escort, escortTargetId });
    advanceClosed(sim, 0.5);
    expect(group.awareness.maneuver.type).toBe('ordinary');
    expect(battle.consideredBy.patrol).toBe(true);
  });
  it('interrupts a voluntary approach immediately on the caravan signal without another search', () => {
    const { sim, group, battle } = scene();
    sim.pois.fixtureCaravan = party(810, 'scavengers');
    group.longTermGoal = createGroupGoal(escort);
    advanceClosed(sim, 0.5);
    expect(group.awareness.maneuver).toMatchObject({ type: 'assist', battleId: battleKey(battle) });
    sim.pois.z = party(810, 'raiders');
    startGroupBattles(
      sim.pois,
      sim.activeBattles,
      [battleContact('z', 'fixtureCaravan')],
      sim.currentTime,
    );
    advanceClosed(sim, 0.1);
    expect(group.awareness.maneuver).toMatchObject({
      type: 'assist',
      battleId: battleKey(sim.activeBattles[1]),
      order: { type: 'escort', side: 0 },
    });
  });
  it('detects an attack on its employer beyond the signal even while aiding another faction member', () => {
    const { sim, patrol, group, battle } = scene();
    const caravan = party(910, 'scavengers');
    sim.pois.fixtureCaravan = caravan;
    group.longTermGoal = createGroupGoal(escort);
    orderBattleAssist(sim, 'patrol', battle, testVolunteerOrder(1));
    expect(group.awareness.maneuver).toMatchObject({ type: 'assist', battleId: battleKey(battle) });
    sim.pois.z = party(910, 'raiders');
    startGroupBattles(
      sim.pois,
      sim.activeBattles,
      [battleContact('z', 'fixtureCaravan')],
      sim.currentTime,
    );
    const intents = vi.spyOn(reactions, 'rollIntent');
    advanceClosed(sim, 0.5);
    expect(intents).not.toHaveBeenCalled();
    expect(caravan.position.x - patrol.position.x).toBeGreaterThan(ESCORT_RULES.alertRadius);
    expect(group.awareness.maneuver).toMatchObject({
      type: 'assist',
      battleId: battleKey(sim.activeBattles[1]),
      order: { type: 'escort', side: 0 },
    });
    expect(sim.activeBattles[1].consideredBy.patrol).toBe(true);
  });
  it('does not abandon the caravan when its fellow guard is attacked outside signal range', () => {
    const { sim, b, group, battle } = scene();
    group.longTermGoal = createGroupGoal(escort);
    b.group.longTermGoal = createGroupGoal(escort);
    sim.pois.fixtureCaravan = party(850, 'scavengers');
    advanceClosed(sim, 0.5);
    expect(battle.consideredBy.patrol).toBe(true);
    expect(group.awareness.maneuver.type).toBe('ordinary');
  });
});
