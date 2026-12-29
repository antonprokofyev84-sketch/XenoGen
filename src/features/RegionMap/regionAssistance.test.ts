import { afterEach, assert, describe, expect, it } from 'vitest';

import { FACTION_DEFINITIONS } from '@/data/initial/factions';
import { startingRegion } from '@/features/RegionMap/testPopulatedRegion';
import { useGameState } from '@/state/useGameState';
import { battleContact, startGroupBattles } from '@/systems/region/groupContacts';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { stepRegion } from '@/systems/region/stepRegion';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { markFixturePoiForRemoval } from '@/systems/world/testRegionEntry';

afterEach(() => configureGameRng({ mode: 'random' }));

describe('Faction assistance in a synchronized region', () => {
  it('uses the reaction rules of traders and raiders', () => {
    const { pois } = startingRegion();
    expect(pois.fixtureCaravan.group?.groupReactionRules).toBe(
      FACTION_DEFINITIONS.traders.groupReactionRules,
    );
    expect(pois.fixturePatrol.group?.groupReactionRules).toBe(
      FACTION_DEFINITIONS.raiders.groupReactionRules,
    );
  });

  it.each([
    [6, 'ignore'],
    [1, 'volunteer'],
  ] as const)('persists the decision for seed %i through a real world sync', (seed, decision) => {
    const sim = startingRegion();
    const patrol = sim.pois.fixturePatrol;
    patrol.position = { x: 400, y: 300 };
    // В начальной расстановке патруль — мобильная группа с разведкой.
    const group = patrol.group!;
    group.longTermGoal = { type: 'stationary' };
    sim.currentTime += 4.9 * 60_000;
    sim.pois.fixtureCaravan.position = { x: 300, y: 300 };
    sim.pois.fixtureAggressiveGroup.position = { x: 300, y: 300 };
    startGroupBattles(
      sim.pois,
      sim.activeBattles,
      [battleContact('fixtureCaravan', 'fixtureAggressiveGroup')],
      sim.currentTime,
    );
    configureGameRng({ mode: 'seeded', seed });
    stepRegion(sim, 0.1);
    const [battle] = sim.activeBattles;
    expect(battle.consideredBy.fixturePatrol).toBe(true);
    const { maneuver } = group.awareness;
    const order = maneuver.type === 'assist' ? maneuver.order : undefined;
    if (decision === 'ignore') expect(order).toBeUndefined();
    else
      expect(order).toEqual({
        type: 'volunteer',
        side: 0,
        intents: { fixtureAggressiveGroup: 'sympathetic', fixtureCaravan: 'hostile' },
        pStart: 90,
      });
    useGameState.getState().world.actions.synchronizeRegion(sim);
    const reopened = createRegionSimulation(useGameState.getState());
    const copy = reopened.activeBattles[0];
    expect(copy.consideredBy).toEqual(battle.consideredBy);
    expect(copy.consideredBy).not.toBe(battle.consideredBy);
    // После синхронизации свободный патруль сохранил собственную память и манёвр.
    const memory = reopened.pois.fixturePatrol.group!.awareness;
    expect(memory.maneuver).toEqual(maneuver);
    const saved = memory.maneuver.type === 'assist' ? memory.maneuver.order : undefined;
    if (decision === 'volunteer') {
      assert(saved?.type === 'volunteer');
      assert(order?.type === 'volunteer');
      expect(saved).not.toBe(order);
      expect(saved.intents).not.toBe(order.intents);
    } else expect(memory.maneuver.type).toBe('ordinary');
    configureGameRng({ mode: 'seeded', seed: 1 });
    stepRegion(reopened, 0.1);
    expect(gameRng()).toBe(createSeededRng(1)());
    expect(memory.maneuver).toEqual(maneuver);
    markFixturePoiForRemoval('fixtureAggressiveGroup');
    const cancelled = createRegionSimulation(useGameState.getState());
    expect(cancelled.activeBattles).toEqual([]);
    expect(cancelled.pois.fixturePatrol.group?.awareness.maneuver.type).toBe('ordinary');
  });
});
