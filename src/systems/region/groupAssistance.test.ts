import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ESCORT_TEMPLATES } from '@/data/initial/fixtures/escort.fixture';
import { REACTION_PROFILES } from '@/data/initial/reactionProfiles';
import { ESCORT_RULES, REGION_POI_CONTACT_DISTANCE } from '@/data/region.rules';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { createParticipant, withdrawBattleGroup } from '@/systems/region/groupBattle';
import {
  battleContact,
  orderBattleAssist,
  startGroupBattles,
} from '@/systems/region/groupContacts';
import { createGroupGoal } from '@/systems/region/groupPatrol';
import { assistanceChance } from '@/systems/region/groupReaction';
import { createTestGroup, testRegionSnapshot } from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { RegionPoi, RegionPoiSnapshot } from '@/types/region.types';

const size = { width: 1600, height: 1600 };
const scouting = { strength: 100, innerRadius: 300, outerRadius: 400 };
const escort = ESCORT_TEMPLATES.fixturePatrol.movement;
const seed = (value: number) => configureGameRng({ mode: 'seeded', seed: value });
beforeEach(() => seed(13));
afterEach(() => configureGameRng({ mode: 'random' }));

function party(x: number, faction = 'independents') {
  return {
    templateId: 'fixturePatrol',
    discoveryState: 'hidden',
    discoveryDifficulty: 1000,
    lifetimeDaysLeft: null,
    position: { x, y: 800 },
    ...createTestGroup({ faction, profile: REACTION_PROFILES.peaceful }),
  } satisfies RegionPoi;
}

function scene(mutual = false, defenders = 1) {
  const a = party(600, 'raiders');
  const b = party(600);
  b.group.headcount = defenders;
  const patrol = party(680);
  const group = patrol.group;
  group.assistance = 100;
  group.detection = scouting;
  // Первый поиск через полминуты, залп через пять минут после контакта.
  const sim = testRegionSnapshot({ a, b, patrol }, size, 4.5 * 60_000);
  startGroupBattles(
    sim.pois,
    sim.activeBattles,
    [battleContact('a', 'b', mutual)],
    sim.currentTime,
  );
  return { a, b, patrol, group, sim, battle: sim.activeBattles[0] };
}

function advance(sim: RegionPoiSnapshot, minutes: number, held?: string) {
  sim.currentTime += minutes * 60_000;
  return catchUpGroups(sim, minutes, held);
}

describe('Willingness and relative strength', () => {
  it.each([
    [0, 0, 0],
    [25, 5, 45],
    [50, 20, 80],
    [75, 50, 95],
    [100, 100, 100],
  ])(
    'interpolates assistance %i and clamps both ends of the strength ratio',
    (level, weak, strong) => {
      expect(assistanceChance(level, 1, 1)).toBe(level);
      expect(assistanceChance(level, 1, 2)).toBe(weak);
      expect(assistanceChance(level, 1, 100)).toBe(weak);
      expect(assistanceChance(level, 2, 1)).toBe(strong);
      expect(assistanceChance(level, 100, 1)).toBe(strong);
    },
  );
  it('interpolates along both axes including the logarithmic power ratio', () => {
    expect(assistanceChance(37.5, Math.SQRT2, 1)).toBeCloseTo(50);
  });
  it.each([false, true])(
    'counts the observer and all live opponents, second attacker present = %s',
    (extra) => {
      const { sim, battle, group } = scene();
      group.assistance = 50;
      if (extra) {
        sim.pois.c = party(600, 'scavengers');
        battle.sides[0].push(createParticipant('c', sim.pois.c));
      }
      // После обнаружения 77,27% проходит при 2:1 (80%), но не при 2:2 (50%).
      seed(5);
      advance(sim, 0.5);
      expect(battle.decisions.patrol).toBe(extra ? 'ignore' : 'assist');
    },
  );
  it('counts allied reinforcements at their current strength after the initiator leaves', () => {
    const { sim, battle, group, a } = scene();
    group.assistance = 50;
    const ally = party(600, 'scavengers');
    const enemy = party(600, 'raiders');
    Object.assign(sim.pois, { ally, enemy });
    enemy.group.headcount = 2;
    ally.group.fighterPower = 2;
    battle.sides[1].push(createParticipant('ally', ally));
    battle.sides[0].push(createParticipant('enemy', enemy));
    withdrawBattleGroup(sim.activeBattles, 'a', a.group.headcount, a.regionLevelOverrides);
    delete sim.pois.a;
    seed(5);
    advance(sim, 0.5);
    expect(battle.decisions.patrol).toBe('assist');
  });
});

describe('NPC discovery and battle decisions', () => {
  it.each([
    ['independents', 'assist'],
    ['raiders', 'ignore'],
  ])(
    'judges volunteers and defenders by their employers when hired by %s',
    (employerFactionId, decision) => {
      const { sim, battle, patrol, b } = scene();
      b.group = { ...b.group, faction: 'mercenarys', employerFactionId: 'independents' };
      patrol.group = { ...patrol.group, faction: 'mercenarys', employerFactionId };
      advance(sim, 0.5);
      expect(battle.decisions.patrol).toBe(decision);
    },
  );

  it('sends a peaceful patrol to the hidden battle, preserving player knowledge and volley time', () => {
    const { sim, battle, group } = scene();
    advance(sim, 0.4);
    expect(battle.decisions).toEqual({});
    advance(sim, 0.1);
    expect(group.awareness.maneuver).toMatchObject({
      type: 'assist',
      side: 1,
      battleId: battle.id,
      radius: REGION_POI_CONTACT_DISTANCE,
    });
    advance(sim, 4);
    expect(battle.sides[1].map(({ poiId }) => poiId)).toEqual(['b', 'patrol']);
    expect(battle.discoveryState).toBe('hidden');
    expect(battle.nextTickAt).toBe(9.5 * 60_000);
    for (const poi of Object.values(sim.pois)) expect(poi.discoveryState).toBe('hidden');
  });
  it('makes no assistance roll before successful detection even if the player sees the battle', () => {
    const { sim, battle, group } = scene();
    battle.discoveryState = 'revealed';
    group.detection = { ...scouting, strength: 29 };
    seed(5);
    advance(sim, 0.5);
    expect(battle.decisions).toEqual({});
    const rng = createSeededRng(5);
    rng();
    expect(gameRng()).toBe(rng());
    group.detection = scouting;
    seed(102);
    advance(sim, 5);
    expect(battle.decisions.patrol).toBe('assist');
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
    advance(sim, 0.5);
    expect(battle.decisions).toEqual({});
    expect(gameRng()).toBe(createSeededRng(7)());
  });
  it('keeps an aggressive patrol with zero assistance out of the battle', () => {
    const { sim, group, battle } = scene();
    group.assistance = 0;
    group.profile = REACTION_PROFILES.fixtureAggressive;
    advance(sim, 0.5);
    expect(battle.decisions.patrol).toBe('ignore');
    expect(group.awareness.maneuver.type).toBe('ordinary');
  });
  it('uses the flight profile for the portion left after refusing assistance', () => {
    const { sim, group, battle, patrol } = scene();
    group.assistance = 25;
    group.profile = REACTION_PROFILES.fixtureCowardly;
    seed(5);
    advance(sim, 1);
    expect(battle.decisions.patrol).toBe('flee');
    expect(group.awareness.maneuver.type).toBe('flee');
    expect(patrol.position.x).toBeGreaterThan(680);
  });
  it.each(['mutual', 'both', 'attacker', 'neither'])('stays neutral in a %s encounter', (kind) => {
    const { sim, group, battle, a, b } = scene(kind === 'mutual');
    if (kind === 'both') a.group.faction = b.group.faction;
    if (kind === 'attacker') group.faction = a.group.faction;
    if (kind === 'neither') group.faction = 'scavengers';
    advance(sim, 0.5);
    expect(battle.decisions.patrol).toBe('ignore');
    expect(group.awareness.maneuver.type).toBe('ordinary');
  });
  it.each([740, 760])('picks the nearest eligible battle with an ID tie break at x=%i', (x) => {
    const { sim, group, battle } = scene();
    sim.pois.c = party(x);
    sim.pois.d = party(x, 'raiders');
    startGroupBattles(sim.pois, sim.activeBattles, [battleContact('d', 'c')], sim.currentTime);
    advance(sim, 0.5);
    const nearest = x === 740 ? sim.activeBattles[1] : battle;
    expect(group.awareness.maneuver).toMatchObject({
      type: 'assist',
      battleId: nearest.id,
      side: x === 740 ? 0 : 1,
    });
    expect(sim.activeBattles.map((entry) => entry.decisions.patrol).sort()).toEqual([
      'assist',
      'ignore',
    ]);
  });
  it('preserves a refusal across ten further searches without consuming another roll', () => {
    const { sim, group, battle } = scene();
    group.assistance = 50;
    seed(10);
    advance(sim, 0.5);
    expect(battle.decisions.patrol).toBe('ignore');
    const reference = structuredClone(sim);
    // scene создаёт patrol с группой. В эталоне отключаем поиск после первого решения.
    delete reference.pois.patrol.group!.detection;
    // С этим seed обе стороны промахиваются на протяжении десяти залпов.
    seed(102);
    advance(sim, 50);
    const next = gameRng();
    expect(sim.activeBattles).toHaveLength(1);
    expect(battle.decisions.patrol).toBe('ignore');
    seed(102);
    advance(reference, 50);
    expect(sim.activeBattles).toEqual(reference.activeBattles);
    expect(gameRng()).toBe(next);
  });
  it('cancels the approach when allies win before the patrol arrives', () => {
    const { sim, patrol, group, b } = scene(false, 15);
    patrol.position.x = 850;
    b.group.fighterPower = 100;
    const outcomes = advance(sim, 5);
    expect(outcomes[0].winnerIds).toEqual(['b']);
    expect(group.awareness.maneuver.type).toBe('ordinary');
    expect(patrol.position.x).toBeLessThan(850);
    expect(patrol.position.x).toBeGreaterThan(600 + REGION_POI_CONTACT_DISTANCE);
  });
  it('excludes the held speaker until the next regular search after leaving', () => {
    const { sim, battle, group } = scene();
    advance(sim, 1, 'patrol');
    expect(battle.decisions).toEqual({});
    expect(group.awareness.maneuver.type).toBe('ordinary');
    seed(102);
    advance(sim, 4.4);
    expect(battle.decisions).toEqual({});
    advance(sim, 0.1);
    expect(battle.decisions.patrol).toBe('assist');
  });
});

describe('Escort priority', () => {
  it('does not call an escort when the protected group volunteers in another battle', () => {
    const { sim, battle } = scene();
    const guard = party(710, 'scavengers');
    guard.group.longTermGoal = createGroupGoal({ ...escort, targetPoiId: 'patrol' });
    sim.pois.guard = guard;
    advance(sim, 4.5);
    expect(battle.sides[1].map(({ poiId }) => poiId)).toEqual(['b', 'patrol']);
    expect(battle.decisions.patrol).toBe('assist');
    expect(battle.decisions.guard).toBeUndefined();
    expect(guard.group.awareness.maneuver.type).toBe('ordinary');
  });

  it('does not send a caravan to assist its own guard even if the faction always helps', () => {
    const { sim, group, b, battle } = scene();
    b.group.longTermGoal = createGroupGoal({ ...escort, targetPoiId: 'patrol' });
    advance(sim, 0.5);
    expect(group.awareness.maneuver.type).toBe('ordinary');
    expect(battle.decisions.patrol).toBe('ignore');
  });
  it('never sends a guard to fight its own employer on behalf of its faction', () => {
    const { sim, group, battle } = scene();
    group.longTermGoal = createGroupGoal({ ...escort, targetPoiId: 'a' });
    advance(sim, 0.5);
    expect(battle.decisions.patrol).toBe('ignore');
    expect(group.awareness.maneuver.type).toBe('ordinary');
  });
  it('interrupts a voluntary approach immediately on the caravan signal without another search', () => {
    const { sim, group, battle } = scene();
    sim.pois.fixtureCaravan = party(810, 'scavengers');
    group.longTermGoal = createGroupGoal(escort);
    advance(sim, 0.5);
    expect(group.awareness.maneuver).toMatchObject({ type: 'assist', battleId: battle.id });
    sim.pois.z = party(810, 'raiders');
    startGroupBattles(
      sim.pois,
      sim.activeBattles,
      [battleContact('z', 'fixtureCaravan')],
      sim.currentTime,
    );
    advance(sim, 0.1);
    expect(group.awareness.maneuver).toMatchObject({
      type: 'assist',
      battleId: sim.activeBattles[1].id,
      escortTargetId: 'fixtureCaravan',
      radius: ESCORT_RULES.supportRadius,
    });
  });
  it('detects an attack on its employer beyond the signal even while aiding another faction member', () => {
    const { sim, patrol, group, battle } = scene();
    const caravan = party(910, 'scavengers');
    sim.pois.fixtureCaravan = caravan;
    group.longTermGoal = createGroupGoal(escort);
    orderBattleAssist(sim, 'patrol', battle, 1);
    expect(group.awareness.maneuver).toMatchObject({ type: 'assist', battleId: battle.id });
    sim.pois.z = party(910, 'raiders');
    startGroupBattles(
      sim.pois,
      sim.activeBattles,
      [battleContact('z', 'fixtureCaravan')],
      sim.currentTime,
    );
    group.assistance = 0;
    advance(sim, 0.5);
    expect(caravan.position.x - patrol.position.x).toBeGreaterThan(ESCORT_RULES.alertRadius);
    expect(group.awareness.maneuver).toMatchObject({
      type: 'assist',
      battleId: sim.activeBattles[1].id,
      radius: ESCORT_RULES.supportRadius,
      side: 0,
    });
  });
  it('does not abandon the caravan when its fellow guard is attacked outside signal range', () => {
    const { sim, b, group, battle } = scene();
    group.longTermGoal = createGroupGoal(escort);
    b.group.longTermGoal = createGroupGoal(escort);
    sim.pois.fixtureCaravan = party(850, 'scavengers');
    advance(sim, 0.5);
    expect(battle.decisions.patrol).toBe('ignore');
    expect(group.awareness.maneuver.type).toBe('ordinary');
  });
});
