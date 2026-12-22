import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { INITIAL_POIS_BY_CELL } from '@/data/initial/pois';
import { REGION_MAP_DEFINITIONS } from '@/data/initial/regions';
import { poiDraft } from '@/state/gameSlices/poi';
import { worldDraft } from '@/state/gameSlices/world';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { createRegionPlace } from '@/systems/region/createRegionPlace';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { configureGameRng } from '@/systems/rolls/rng';
import * as factory from '@/systems/world/initialWorldFactory';
import {
  enterFixtureHub,
  setFixturePopulationTemplate,
  setFixtureRegionTime,
} from '@/systems/world/testRegionEntry';
import type { RegionSimulation } from '@/types/region.types';
import type { CellNode, NonCellPoiNode } from '@/types/worldNode.types';
import { getNextTimeOfDayStart, resolveTimeOfDay } from '@/utils/timeOfDay';

const state = () => useGameState.getState();
const region = () => {
  // Каждый тест запускает bootstrap, создающий снимок стартовой клетки 0-0.
  return state().world.regions['0-0']!;
};
const update = (operation: (draft: StoreState) => void) =>
  useGameState.setState(produce(state(), operation));
const contact = { x: 1120, y: 1100 };
function arrival(minutes: number): RegionSimulation {
  const sim = createRegionSimulation(state());
  sim.currentTime += minutes * 60_000;
  sim.partyPosition = contact;
  sim.movementTarget = { type: 'poi', poiId: 'fixtureHub' };
  return sim;
}

beforeEach(() => {
  configureGameRng({ mode: 'seeded', seed: 812 });
  useGameState.setState(useGameState.getInitialState(), true);
  state().characters.actions.resetProtagonist();
  state().world.actions.startNewGame();
});

afterEach(() => {
  vi.restoreAllMocks();
  configureGameRng({ mode: 'random' });
});

describe('World dispatch and map synchronization', () => {
  const first = 'dynamic:0-0:1';
  const second = 'dynamic:0-0:2';
  const third = 'dynamic:0-0:3';
  const midnight = new Date('2069-05-11T00:00:00').getTime();

  beforeEach(({ onTestFinished }) => {
    const hub = POI_TEMPLATES.fixtureHub;
    const placements = INITIAL_POIS_BY_CELL['0-0'];
    onTestFinished(() => {
      POI_TEMPLATES.fixtureHub = hub;
      delete POI_TEMPLATES.testPack;
      INITIAL_POIS_BY_CELL['0-0'] = placements;
    });
    INITIAL_POIS_BY_CELL['0-0'] = placements?.filter(
      (poi) => !POI_TEMPLATES[poi.templateId].movement && poi.id !== 'fixtureDogDen',
    );
    POI_TEMPLATES.testPack = {
      archetypeId: 'fixtureAggressive',
      details: { faction: 'raiders' },
      population: {},
      movement: { behavior: 'patrol', anchor: { type: 'source' }, radius: 200 },
    };
    POI_TEMPLATES.fixtureHub = {
      ...hub,
      population: { headcount: 12, minGarrison: 5, maxGroups: 2 },
      onDayPass: [
        {
          effects: [2, 5].map((size) => ({
            type: 'spawnGroup',
            templateId: 'testPack',
            headcount: { min: size, max: size },
          })),
        },
      ],
    };
    state().world.actions.startNewGame();
    setFixtureRegionTime(midnight - 60_000);
  });

  it('shares the place counter and keeps individual thresholds across losses and reopening', () => {
    const sim = arrival(1);
    expect(
      createRegionPlace(sim, { templateId: 'fixtureRegionWorkshop', position: { x: 100, y: 100 } }),
    ).toBe(first);
    const commits = vi.fn();
    const unsubscribe = useGameState.subscribe(commits);
    try {
      update((draft) => worldDraft.commitRegion(draft, sim));
    } finally {
      unsubscribe();
    }
    expect(commits).toHaveBeenCalledTimes(1);
    expect(region().nextDynamicPoiSequence).toBe(4);
    expect(state().poiSlice.pois.fixtureHub).toMatchObject({ population: { headcount: 5 } });
    const after = createRegionSimulation(state());
    for (const id of [second, third]) {
      // Оба экземпляра testPack созданы мобильными в эту полночь.
      after.pois[id].group!.headcount--;
    }
    update((draft) => worldDraft.commitRegion(draft, after));
    enterFixtureHub();
    update((draft) => worldDraft.returnToRegion(draft));
    const reopened = createRegionSimulation(state());
    expect(reopened.pois[second].group).toMatchObject({ headcount: 1, maxHeadcount: 2 });
    expect(reopened.pois[third].group).toMatchObject({ headcount: 4, maxHeadcount: 5 });
    expect(
      createRegionPlace(reopened, { templateId: 'fixtureRegionWorkshop', position: contact }),
    ).toBe('dynamic:0-0:4');
  });

  it('starts patrols at midnight during a visit and only moves them for the remaining time', () => {
    enterFixtureHub();
    state().world.actions.changeTime(2);
    expect(region().lastSimulatedTime).toBe(midnight);
    const hub = state().poiSlice.pois.fixtureHub as NonCellPoiNode;
    expect((state().poiSlice.pois[first] as NonCellPoiNode).regionPosition).toEqual(
      hub.regionPosition,
    );
    update((draft) => worldDraft.returnToRegion(draft));
    const sim = createRegionSimulation(state());
    expect(sim.currentTime).toBe(midnight + 60_000);
    expect(sim.pois[first].position).not.toEqual(hub.regionPosition);
    expect(sim.pois[second].group?.headcount).toBe(5);
    expect(region().nextDynamicPoiSequence).toBe(3);
  });

  it('rolls back both dispatches and the ID counter if the second creation fails', () => {
    const original = factory.createPoiNode;
    vi.spyOn(factory, 'createPoiNode')
      .mockImplementationOnce(original)
      .mockImplementationOnce(() => {
        throw new Error('test creation failure');
      });
    const before = state();
    expect(() => state().world.actions.changeTime(1)).toThrow('test creation failure');
    expect(state()).toBe(before);
    expect(region().nextDynamicPoiSequence).toBe(1);
    expect(state().poiSlice.pois[first]).toBeUndefined();
    expect(state().poiSlice.pois.fixtureHub).toMatchObject({ population: { headcount: 12 } });
  });
});

describe('Region runtime and world draft integration', () => {
  it('creates a fresh serializable snapshot and independent POI positions on each new game', () => {
    expect(region()).toEqual({
      nextDynamicPoiSequence: 1,
      activeBattles: [],
      travelMode: 'normal',
      partyPosition: { x: 688, y: 832 },
      movementTarget: null,
      lastSimulatedTime: state().world.currentTime,
      camp: null,
    });
    expect(state().poiSlice.pois.fixtureHub).toMatchObject({
      rootCellId: '0-0',
      regionPosition: { x: 1136, y: 1104 },
    });
    expect(region().partyPosition).not.toBe(REGION_MAP_DEFINITIONS['0-0']?.startPosition);
    expect((state().poiSlice.pois.fixtureHub as NonCellPoiNode).regionPosition).not.toBe(
      INITIAL_POIS_BY_CELL['0-0']?.find((poi) => poi.id === 'fixtureHub')?.regionPosition,
    );
    expect(state().poiSlice.pois.fixtureOpenSite).not.toHaveProperty('regionPosition');
    expect(state().poiSlice.pois['1-0']).toBeDefined();
    expect(state().world.regions['1-0']).toBeUndefined();
    expect(state().party.currentPartyPosition).toBe('0-0');
    expect(state().ui.currentScreen).toBe('regionMap');

    update((draft) => {
      worldDraft.commitRegion(draft, arrival(10));
      worldDraft.enterPoiFromRegion(draft, 'fixtureHub');
      const hub = draft.poiSlice.pois.fixtureHub as NonCellPoiNode;
      hub.regionPosition = { x: 500, y: 600 };
    });
    const time = state().world.currentTime;
    state().world.actions.startNewGame();

    expect(region()).toEqual({
      nextDynamicPoiSequence: 1,
      activeBattles: [],
      travelMode: 'normal',
      partyPosition: { x: 688, y: 832 },
      movementTarget: null,
      lastSimulatedTime: time,
      camp: null,
    });
    expect(JSON.parse(JSON.stringify(state().world.regions))).toEqual(state().world.regions);
    expect(REGION_MAP_DEFINITIONS['0-0']?.startPosition).toEqual({ x: 688, y: 832 });
    expect(
      INITIAL_POIS_BY_CELL['0-0']?.find((poi) => poi.id === 'fixtureHub')?.regionPosition,
    ).toEqual({ x: 1136, y: 1104 });
    expect(state().poiSlice.pois.fixtureHub).toHaveProperty('regionPosition', { x: 1136, y: 1104 });
  });

  it('commits positions, route and elapsed time atomically without keeping simulation references', () => {
    const position = { x: 900, y: 900 };
    const targetPosition = { x: 1200, y: 1300 };
    const poiPosition = { x: 1150, y: 1110 };
    const sim = arrival(15);
    sim.partyPosition = position;
    sim.movementTarget = { type: 'point', position: targetPosition };
    sim.pois.fixtureHub.position = poiPosition;
    const time = state().world.currentTime;
    const observations: StoreState[] = [];
    const unsubscribe = useGameState.subscribe((next) => observations.push(next));

    update((draft) => worldDraft.commitRegion(draft, sim));
    unsubscribe();

    expect(observations).toHaveLength(1);
    expect(observations[0].world.currentTime).toBe(time + 15 * 60_000);
    expect(region()).toMatchObject({
      partyPosition: position,
      movementTarget: { type: 'point', position: targetPosition },
      lastSimulatedTime: time + 15 * 60_000,
    });
    expect(state().poiSlice.pois.fixtureHub).toHaveProperty('regionPosition', poiPosition);
    expect(state().party.currentPartyPosition).toBe('0-0');

    position.x = 1;
    targetPosition.y = 2;
    poiPosition.x = 3;
    expect(region().partyPosition).toEqual({ x: 900, y: 900 });
    expect(region().movementTarget).toEqual({ type: 'point', position: { x: 1200, y: 1300 } });
    expect(state().poiSlice.pois.fixtureHub).toHaveProperty('regionPosition', { x: 1150, y: 1110 });
  });

  it('opens the POI after committing arrival, clearing the route and preserving the contact point', () => {
    const time = state().world.currentTime;
    const stamina = state().characters.byId.protagonist.stamina;
    let entered = false;

    update((draft) => {
      worldDraft.commitRegion(draft, arrival(12));
      entered = worldDraft.enterPoiFromRegion(draft, 'fixtureHub');
    });

    expect(entered).toBe(true);
    expect(state().world.currentTime).toBe(time + 12 * 60_000);
    expect(state().characters.byId.protagonist.stamina).toBe(stamina);
    expect(region()).toMatchObject({
      partyPosition: contact,
      movementTarget: null,
    });
    expect(state().party.currentPartyPosition).toBe('fixtureHub');
    expect(state().interactionSlice.currentInteraction?.poiId).toBe('fixtureHub');
    expect(state().ui.currentScreen).toBe('poiView');
    expect(state().occupancySlice.resolvedPoiIds.fixtureHub).toBe(true);
    expect(state().poiSlice.pois['0-0'].details.visitedTimes).toBe(1);
  });

  it('uses the post-commit schedule when a POI closes at the arrival time slot', () => {
    const time = state().world.currentTime;
    const arrivalTime = getNextTimeOfDayStart(time, 'night');
    update((draft) => {
      const hub = draft.poiSlice.pois.fixtureHub as NonCellPoiNode;
      // fixtureHub всегда получает полное расписание из template при bootstrap.
      hub.schedule![resolveTimeOfDay(arrivalTime)] = 'closed';
    });
    let entered = true;
    update((draft) => {
      worldDraft.commitRegion(draft, arrival((arrivalTime - time) / 60_000));
      entered = worldDraft.enterPoiFromRegion(draft, 'fixtureHub');
    });

    expect(entered).toBe(false);
    expect(state().world.currentTime).toBe(arrivalTime);
    expect(region().partyPosition).toEqual(contact);
    expect(state().party.currentPartyPosition).toBe('0-0');
    expect(state().interactionSlice.currentInteraction).toBeNull();
  });

  it('runs the day tick after applying positions and refuses entry to the removed POI', () => {
    const time = state().world.currentTime;
    const midnight = getNextTimeOfDayStart(time, 'late_night');
    update((draft) => {
      const hub = draft.poiSlice.pois.fixtureHub as NonCellPoiNode;
      hub.details.lifetimeDaysLeft = 1;
    });
    let entered = true;
    update((draft) => {
      const sim = arrival((midnight - time) / 60_000);
      sim.pois.fixtureHub.position = { x: 1100, y: 1100 };
      worldDraft.commitRegion(draft, sim);
      entered = worldDraft.enterPoiFromRegion(draft, 'fixtureHub');
    });

    expect(entered).toBe(false);
    expect(state().poiSlice.pois.fixtureHub).toBeUndefined();
    expect(state().poiSlice.pois['0-0'].childPoiIds).not.toContain('fixtureHub');
    expect(state().world.currentTime).toBe(midnight);
    expect(region().lastSimulatedTime).toBe(midnight);
    expect(state().party.currentPartyPosition).toBe('0-0');
  });

  it('synchronizes only at midnight while resting and catches up the morning on return', () => {
    const start = new Date('2069-05-10T18:00:00').getTime();
    setFixtureRegionTime(start);
    enterFixtureHub();
    state().world.actions.changeTime(3 * 60);
    expect(region().lastSimulatedTime).toBe(start);
    state().world.actions.restUntilMorning();
    expect(state().world.currentTime).toBe(new Date('2069-05-11T07:00:00').getTime());
    expect(region().lastSimulatedTime).toBe(new Date('2069-05-11T00:00:00').getTime());
    expect(region().backgroundSince).toBe(start);
    const morning = state().world.currentTime;
    update((draft) => worldDraft.returnToRegion(draft));
    expect(region().lastSimulatedTime).toBe(morning);
    expect(region().backgroundSince).toBeUndefined();
    expect(state().world.currentTime).toBe(morning);
  });

  it('holds a moving speaker during a timed exit spanning midnight', () => {
    setFixtureRegionTime(new Date('2069-05-10T23:50:00').getTime());
    const sim = createRegionSimulation(state());
    const position = sim.pois.fixturePatrol.position;
    sim.partyPosition = { ...position };
    update((draft) => {
      worldDraft.commitRegion(draft, sim);
      worldDraft.enterPoiFromRegion(draft, 'fixturePatrol');
    });
    expect(state().party.currentPartyPosition).toBe('fixturePatrol');
    update((draft) => worldDraft.returnToRegion(draft, 15));
    expect(state().poiSlice.pois.fixturePatrol).toHaveProperty('regionPosition', position);
    expect(region().lastSimulatedTime).toBe(new Date('2069-05-11T00:05:00').getTime());
    expect(region().backgroundSince).toBeUndefined();
  });

  it('reinforces once per night through exact and approximate absence and resumes at that strength', ({
    onTestFinished,
  }) => {
    const id = 'fixtureStealthGroup';
    const initial = INITIAL_POIS_BY_CELL['0-0'];
    onTestFinished(() => {
      INITIAL_POIS_BY_CELL['0-0'] = initial;
    });
    // Оставляем на карте единственную группу, чтобы проверить несколько ночей без боёв.
    INITIAL_POIS_BY_CELL['0-0'] = initial
      ?.filter((poi) => !POI_TEMPLATES[poi.templateId].movement || poi.id === id)
      .map((poi) => (poi.id === id ? { ...poi, shelterId: 'fixtureHub' } : poi));
    setFixturePopulationTemplate('fixtureHub', { headcount: 10, minGarrison: 5 });
    setFixturePopulationTemplate(id, { headcount: 1, maxHeadcount: 5 });
    state().world.actions.startNewGame();
    setFixtureRegionTime(new Date('2069-05-10T18:00:00').getTime());
    enterFixtureHub();
    state().world.actions.changeTime(3 * 24 * 60);
    const pois = state().poiSlice.pois;
    expect(pois.fixtureHub).toMatchObject({ population: { headcount: 7 } });
    expect(pois[id]).toMatchObject({
      population: { headcount: 4 },
      group: { shelterId: 'fixtureHub' },
    });
    update((draft) => worldDraft.returnToRegion(draft));
    expect(createRegionSimulation(state()).pois[id].group).toMatchObject({
      headcount: 4,
      maxHeadcount: 5,
    });
    expect(state().poiSlice.pois.fixtureHub).toMatchObject({ population: { headcount: 7 } });
  });

  it('runs each crossed date with the region already synchronized in a single transaction', () => {
    const start = new Date('2069-05-10T18:00:00').getTime();
    setFixtureRegionTime(start);
    enterFixtureHub();
    const ticks: number[] = [];
    const run = poiDraft.runDayPass;
    vi.spyOn(poiDraft, 'runDayPass').mockImplementation((draft) => {
      const current = draft.world.currentTime;
      expect(draft.world.regions['0-0']).toMatchObject({
        lastSimulatedTime: current,
        backgroundSince: start,
      });
      ticks.push(current);
      run(draft);
    });
    const commits = vi.fn();
    const unsubscribe = useGameState.subscribe(commits);
    try {
      state().world.actions.changeTime(3 * 24 * 60);
    } finally {
      unsubscribe();
    }
    expect(commits).toHaveBeenCalledTimes(1);
    expect(ticks).toEqual([11, 12, 13].map((day) => new Date(2069, 4, day).getTime()));
    update((draft) => worldDraft.returnToRegion(draft));
    expect(ticks).toHaveLength(3);
    expect(region().lastSimulatedTime).toBe(new Date('2069-05-13T18:00:00').getTime());
  });

  it.each(['outer', 'nested'])(
    'preserves the contact through visits and returns from the %s POI without extra cost or scouting',
    (source) => {
      // За время визита на карте последовательно появляются место битвы и стая у логова.
      configureGameRng({ mode: 'seeded', seed: 1 });
      update((draft) => {
        worldDraft.commitRegion(draft, arrival(12));
        worldDraft.enterPoiFromRegion(draft, 'fixtureHub');
      });
      state().interactionSlice.actions.continueInteraction();
      state().world.actions.travelToPoi('fixtureOpenSite');
      expect(state().party.currentPartyPosition).toBe('fixtureOpenSite');
      if (source === 'outer') {
        state().interactionSlice.actions.continueInteraction();
        state().world.actions.travelToPoi('fixtureHub');
        expect(state().party.currentPartyPosition).toBe('fixtureHub');
      }
      state().world.actions.changeTime(2 * 24 * 60);
      const time = state().world.currentTime;
      const stamina = state().characters.byId.protagonist.stamina;
      const cache = () =>
        (state().poiSlice.pois.fixtureRegionCache as NonCellPoiNode).details.discoveryState;
      const discoveryState = cache();

      update((draft) => worldDraft.returnToRegion(draft));

      expect(state().world.currentTime).toBe(time);
      expect(state().characters.byId.protagonist.stamina).toBe(stamina);
      expect(cache()).toBe(discoveryState);
      expect(state().party.currentPartyPosition).toBe('0-0');
      expect(state().interactionSlice.currentInteraction).toBeNull();
      expect(state().ui.currentScreen).toBe('regionMap');
      expect(state().poiSlice.pois['dynamic:0-0:2']).toMatchObject({
        templateId: 'wildDogs',
        group: { shelterId: 'fixtureDogDen' },
      });
      expect(region()).toEqual({
        // Общий счётчик расходуют поле боя и стая у логова.
        nextDynamicPoiSequence: 3,
        activeBattles: [],
        travelMode: 'normal',
        partyPosition: contact,
        movementTarget: null,
        lastSimulatedTime: time,
        camp: null,
      });
    },
  );

  it('uses the destination position after an authored relocation to a different outer POI', () => {
    update((draft) => {
      worldDraft.commitRegion(draft, arrival(12));
      worldDraft.enterPoiFromRegion(draft, 'fixtureHub');
      draft.poiSlice.pois.otherSite = factory.createPoiNode(
        {
          id: 'otherSite',
          templateId: 'fixtureOpenSite',
          parentId: '0-0',
          regionPosition: { x: 400, y: 500 },
          details: { discoveryState: 'revealed' },
        },
        draft.poiSlice.pois['0-0'] as CellNode,
        POI_TEMPLATES.fixtureOpenSite,
      );
      draft.poiSlice.pois['0-0'].childPoiIds.push('otherSite');
      worldDraft.relocateToPoi(draft, 'otherSite');
    });
    update((draft) => worldDraft.returnToRegion(draft));

    expect(region().partyPosition).toEqual({ x: 400, y: 500 });
    expect(region().movementTarget).toBeNull();
    expect(state().party.currentPartyPosition).toBe('0-0');
  });
});
