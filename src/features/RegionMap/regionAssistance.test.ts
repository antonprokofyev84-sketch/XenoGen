import { afterEach, describe, expect, it } from 'vitest';

import { FACTION_DEFINITIONS } from '@/data/initial/factions';
import { startingRegion } from '@/features/RegionMap/testPopulatedRegion';
import { useGameState } from '@/state/useGameState';
import { battleContact, startGroupBattles } from '@/systems/region/groupContacts';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { stepRegion } from '@/systems/region/stepRegion';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';

afterEach(() => configureGameRng({ mode: 'random' }));

describe('Faction assistance in a synchronized region', () => {
  it('resolves faction defaults and keeps the caravan override at zero', () => {
    const { pois } = startingRegion();
    expect(FACTION_DEFINITIONS.independents.assistance).toBeGreaterThan(0);
    expect(pois.fixtureCaravan.group?.assistance).toBe(0);
    expect(pois.fixturePatrol.group?.assistance).toBe(FACTION_DEFINITIONS.raiders.assistance);
  });

  it.each([
    [10, 'ignore'],
    [1, 'assist'],
  ] as const)('persists the decision for seed %i through a real world sync', (seed, decision) => {
    const sim = startingRegion();
    const patrol = sim.pois.fixturePatrol;
    patrol.position = { x: 400, y: 300 };
    // В начальной расстановке патруль — мобильная группа с разведкой.
    const group = patrol.group!;
    group.longTermGoal = { type: 'stationary' };
    group.awareness.searchMinutesLeft = 0;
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
    expect(battle.decisions.fixturePatrol).toBe(decision);
    useGameState.getState().world.actions.synchronizeRegion(sim);
    const reopened = createRegionSimulation(useGameState.getState());
    const copy = reopened.activeBattles[0];
    expect(copy.decisions).toEqual(battle.decisions);
    expect(copy.decisions).not.toBe(battle.decisions);
    // После синхронизации свободный патруль сохранил собственную память и манёвр.
    const memory = reopened.pois.fixturePatrol.group!.awareness;
    expect(memory.maneuver.type).toBe(decision === 'assist' ? 'assist' : 'ordinary');
    memory.searchMinutesLeft = 0;
    configureGameRng({ mode: 'seeded', seed: 1 });
    stepRegion(reopened, 0.1);
    expect(gameRng()).toBe(createSeededRng(1)());
    expect(copy.decisions.fixturePatrol).toBe(decision);
    useGameState.getState().poiSlice.actions.markPoiForRemoval('fixtureAggressiveGroup');
    const cancelled = createRegionSimulation(useGameState.getState());
    expect(cancelled.activeBattles).toEqual([]);
    expect(cancelled.pois.fixturePatrol.group?.awareness.maneuver.type).toBe('ordinary');
  });
});
