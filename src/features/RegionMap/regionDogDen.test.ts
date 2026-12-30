import { produce } from 'immer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import { GAME_MINUTES_PER_REAL_SECOND } from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { synchronizeRegion } from '@/features/RegionMap/regionWorld';
import { startingRegion } from '@/features/RegionMap/testPopulatedRegion';
import { useGameState } from '@/state/useGameState';
import { battleContact, startGroupBattles } from '@/systems/region/groupContacts';
import { startGroupBattle } from '@/systems/region/groupEncounters';
import { encounterChances, scriptedDecision } from '@/systems/region/groupReaction';
import { scoutRegionPois } from '@/systems/region/playerScouting';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { stepRegion } from '@/systems/region/stepRegion';
import { testObservation } from '@/systems/region/testGroup';
import { configureGameRng } from '@/systems/rolls/rng';
import { assertValidInitialData } from '@/systems/validation/validateInitialData';
import { markFixturePoiForRemoval, setFixtureRegionTime } from '@/systems/world/testRegionEntry';
import type { RegionSimulation } from '@/types/region.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';

vi.hoisted(() => vi.stubEnv('MODE', 'development'));
afterAll(() => vi.unstubAllEnvs());
afterEach(() => configureGameRng({ mode: 'random' }));

const den = 'fixtureDogDen';
const pack = 'dynamic:0-0:1';
const state = () => useGameState.getState();
const interaction = () => state().interactionSlice.currentInteraction;
const act = (id: string) => state().interactionSlice.actions.performAction(id);
const read = () => {
  while (interaction()?.currentEntry) state().interactionSlice.actions.continueInteraction();
};

function visit(sim: RegionSimulation, id: string) {
  sim.partyPosition = { ...sim.pois[id].position };
  const controller = new RegionController(sim, synchronizeRegion);
  controller.moveToPoi(id);
  controller.confirmEntry();
  read();
}

const midnight = new Date('2069-05-11T00:00:00').getTime();

function crossMidnight(dispatchSeed = 8): RegionSimulation {
  setFixtureRegionTime(midnight - 60_000);
  const controller = new RegionController(
    createRegionSimulation(state()),
    (simulation, command) => {
      // Задаём seed перед полуночным расчётом, чтобы размер стаи не зависел от бросков разведки.
      configureGameRng({ mode: 'seeded', seed: dispatchSeed });
      return synchronizeRegion(simulation, command);
    },
  );
  controller.togglePause();
  controller.advance(1 / GAME_MINUTES_PER_REAL_SECOND);
  // Дальше сценарии меняют позиции в собственной копии снимка после синхронизации.
  return structuredClone(controller.getSimulation());
}

beforeEach(() => {
  startingRegion();
});

describe('Dog den in the trade route valley', () => {
  it('starts with the den revealed and dispatches a hidden, permanent patrol', () => {
    assertValidInitialData(createInitialDataBundle());
    state().characters.actions.setSkill(state().characters.protagonistId, 'scouting', 30);
    const initial = createRegionSimulation(state());
    expect(initial.pois.fixtureFarm).toBeDefined();
    expect(initial.pois[den]).toMatchObject({
      position: { x: 1040, y: 264 },
      discoveryState: 'revealed',
    });
    expect(initial.pois[pack]).toBeUndefined();
    const sim = crossMidnight();
    expect(sim.currentTime).toBe(midnight);
    expect(state().world.currentTime).toBe(midnight);
    expect(state().poiSlice.pois[den]).toMatchObject({ population: { headcount: 7 } });
    expect(state().poiSlice.pois[pack]).toMatchObject({
      group: { shelterId: den },
      population: { headcount: 4, maxHeadcount: 4 },
    });
    const dogs = sim.pois[pack];
    expect(dogs).toMatchObject({
      templateId: 'wildDogs',
      position: sim.pois[den].position,
      discoveryState: 'hidden',
      lifetimeDaysLeft: null,
      group: {
        faction: 'beasts',
        reputation: -80,
        headcount: 4,
        longTermGoal: { type: 'patrol', anchor: { type: 'poi', poiId: den }, radius: 200 },
      },
    });
    // Стая создана из мобильного шаблона wildDogs с включённым обнаружением.
    const groupReactionRules = dogs.group!.groupReactionRules;
    expect(encounterChances(groupReactionRules, 0).avoid).toBeGreaterThan(50);
    expect(encounterChances(groupReactionRules, 100).attack).toBe(100);
    stepRegion(sim, 1);
    expect(dogs.position).not.toEqual(sim.pois[den].position);
    sim.partyPosition = { ...dogs.position };
    scoutRegionPois(sim);
    expect(dogs.discoveryState).toBe('revealed');
    visit(sim, pack);
    expect(interaction()?.activeFrameId).toBe('wildDogs:observe');
    act('wildDogs:ambush');
    expect(interaction()?.groupDefenderIds).toEqual([pack]);
    expect(interaction()?.garrisonHeadcount).toBeUndefined();
  });

  it('keeps the nightly gain without creating a pack when the dispatch roll fails', () => {
    const sim = crossMidnight(5);
    expect(state().poiSlice.pois[den]).toMatchObject({ population: { headcount: 11 } });
    expect(sim.nextDynamicPoiSequence).toBe(1);
    expect(sim.pois[pack]).toBeUndefined();
  });

  it('offers retreat from an aggressive pack and respects the reprieve on a second visit', () => {
    const sim = crossMidnight();
    const dogs = sim.pois[pack];
    dogs.discoveryState = 'revealed';
    // У стаи wildDogs есть память наблюдений за отрядом игрока.
    dogs.group!.awareness.observations.$player = testObservation(
      dogs.position,
      scriptedDecision('aggressive'),
      { time: sim.currentTime },
    );
    visit(sim, pack);
    expect(interaction()?.activeFrameId).toBe('wildDogs:attack');
    act('wildDogs:backAway');
    visit(createRegionSimulation(state()), pack);
    expect(interaction()?.activeFrameId).toBe('wildDogs');
    act('wildDogs:fight');
    expect(interaction()?.groupDefenderIds).toEqual([pack]);
  });

  it('shows a garrison of zero separately from an encounter without a garrison', () => {
    const sim = createRegionSimulation(state());
    visit(sim, den);
    useGameState.setState(
      produce(state(), (draft) => {
        const place = draft.poiSlice.pois[den] as NonCellPoiNode;
        if (!place.population) throw new Error('Expected den population');
        place.population.headcount = 0;
      }),
    );
    act('fixtureDogDen:fight');
    expect(interaction()).toMatchObject({
      garrisonHeadcount: 0,
      currentEntry: { blocks: ['Test battle · Identified defenders', 'Garrison · 0 fighters'] },
    });
  });

  it('keeps a hidden guard at 80 separate from the garrison and checks distance again at 81', () => {
    const sim = crossMidnight();
    const { x, y } = sim.pois[den].position;
    sim.pois[pack].position = { x: x + 80, y };
    visit(sim, den);
    expect(interaction()?.groupDefenderIds).toBeUndefined();
    act('fixtureDogDen:fight');
    expect(interaction()).toMatchObject({
      activeFrameId: 'fixtureDogDen:battle',
      garrisonHeadcount: 7,
      groupDefenderIds: [pack],
      currentEntry: { blocks: ['Test battle · Identified defenders', 'Garrison · 7 fighters'] },
    });
    read();
    act('fixture:groupEndTestBattle');
    const next = createRegionSimulation(state());
    expect(next.pois[pack].group?.awareness.observations.$player.ignoreUntil).toBe(
      next.currentTime + 15 * 60_000,
    );
    next.pois[pack].position = { x: x + 81, y };
    visit(next, den);
    act('fixtureDogDen:fight');
    expect(interaction()?.groupDefenderIds).toEqual([]);
  });

  it('shows a scouted pack on its own line', () => {
    state().characters.actions.setSkill(state().characters.protagonistId, 'scouting', 30);
    const sim = crossMidnight();
    sim.partyPosition = { ...sim.pois[den].position };
    scoutRegionPois(sim);
    visit(sim, den);
    act('fixtureDogDen:fight');
    expect(interaction()?.currentEntry?.blocks).toEqual([
      'Test battle · Identified defenders',
      'Garrison · 7 fighters',
      expect.stringContaining('Wild Dogs · 4 fighters'),
    ]);
  });

  it('leaves a nearby pack in its existing NPC battle', () => {
    const sim = crossMidnight();
    const enemy = 'fixtureAggressiveGroup';
    sim.pois[enemy].position = { ...sim.pois[den].position };
    startGroupBattles(sim.pois, sim.activeBattles, [battleContact(enemy, pack)], sim.currentTime);
    visit(sim, den);
    act('fixtureDogDen:fight');
    expect(interaction()?.groupDefenderIds).toEqual([]);
    expect(state().world.regions['0-0']?.activeBattles).toEqual(sim.activeBattles);
  });

  it('defends a bridge instead of its base and keeps the assignment after the base is gone', () => {
    const sim = crossMidnight();
    const bridge = 'fixtureHarbor';
    sim.pois[bridge].position = { ...sim.pois[den].position };
    // У отправленной стаи меняется только задание, база остаётся прежней.
    sim.pois[pack].group!.longTermGoal = {
      type: 'patrol',
      anchor: { type: 'poi', poiId: bridge },
      radius: 200,
    };
    visit(sim, den);
    act('fixtureDogDen:fight');
    expect(interaction()?.groupDefenderIds).toEqual([]);
    read();
    act('fixture:groupEndTestBattle');
    markFixturePoiForRemoval(den);
    expect((state().poiSlice.pois[pack] as NonCellPoiNode).group?.shelterId).toBeUndefined();
    visit(createRegionSimulation(state()), bridge);
    useGameState.setState(
      produce(state(), (draft) => {
        startGroupBattle(draft, draft.poiSlice.pois[bridge] as NonCellPoiNode);
      }),
    );
    expect(interaction()?.garrisonHeadcount).toBeUndefined();
    expect(interaction()?.groupDefenderIds).toEqual([pack]);
  });

  it('does not treat a patrol around the den’s coordinates as its guard', () => {
    const sim = crossMidnight();
    // У стаи есть долгосрочное задание. Меняем только тип якоря.
    sim.pois[pack].group!.longTermGoal = {
      type: 'patrol',
      anchor: { type: 'point', position: sim.pois[den].position },
      radius: 200,
    };
    visit(sim, den);
    act('fixtureDogDen:fight');
    expect(interaction()?.groupDefenderIds).toEqual([]);
  });

  it('releases the surviving patrol when its den disappears', () => {
    crossMidnight();
    markFixturePoiForRemoval(den);
    const sim = createRegionSimulation(state());
    expect(sim.pois[den]).toBeUndefined();
    expect(sim.pois[pack].group?.longTermGoal.type).toBe('wander');
    expect((state().poiSlice.pois[pack] as NonCellPoiNode).group?.shelterId).toBeUndefined();
  });
});
