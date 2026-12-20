import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { INITIAL_POIS_BY_CELL } from '@/data/initial/pois';
import { REGION_MAP_DEFINITIONS } from '@/data/initial/regions';
import { worldDraft } from '@/state/gameSlices/world';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { configureGameRng } from '@/systems/rolls/rng';
import type { RegionSimulation } from '@/types/region.types';
import type { CellNode, NonCellPoiNode } from '@/types/worldNode.types';
import { getNextTimeOfDayStart, resolveTimeOfDay } from '@/utils/timeOfDay';

import { createPoiNode } from './initialWorldFactory';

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
  configureGameRng({ mode: 'random' });
});

describe('Region runtime and world draft integration', () => {
  it('creates a fresh serializable snapshot and independent POI positions on each new game', () => {
    expect(region()).toEqual({
      nextPoiSequence: 1,
      activeBattles: [],
      travelMode: 'normal',
      partyPosition: { x: 688, y: 832 },
      movementTarget: null,
      lastSimulatedTime: state().world.currentTime,
      camp: null,
      scoutMinutesLeft: 5,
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
      nextPoiSequence: 1,
      activeBattles: [],
      travelMode: 'normal',
      partyPosition: { x: 688, y: 832 },
      movementTarget: null,
      lastSimulatedTime: time,
      camp: null,
      scoutMinutesLeft: 5,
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

  it.each(['outer', 'nested'])(
    'preserves the contact through visits and returns from the %s POI without extra cost or scouting',
    (source) => {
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
      const scoutMinutesLeft = region().scoutMinutesLeft;

      update((draft) => worldDraft.returnToRegion(draft));

      expect(state().world.currentTime).toBe(time);
      expect(state().characters.byId.protagonist.stamina).toBe(stamina);
      expect(region().scoutMinutesLeft).toBe(scoutMinutesLeft);
      expect(state().party.currentPartyPosition).toBe('0-0');
      expect(state().interactionSlice.currentInteraction).toBeNull();
      expect(state().ui.currentScreen).toBe('regionMap');
      expect(region()).toEqual({
        // С seed 812 только при выходе из вложенного POI за время визита возникает место битвы.
        nextPoiSequence: source === 'outer' ? 1 : 2,
        activeBattles: [],
        travelMode: 'normal',
        partyPosition: contact,
        movementTarget: null,
        lastSimulatedTime: time,
        camp: null,
        scoutMinutesLeft: 5,
      });
    },
  );

  it('uses the destination position after an authored relocation to a different outer POI', () => {
    update((draft) => {
      worldDraft.commitRegion(draft, arrival(12));
      worldDraft.enterPoiFromRegion(draft, 'fixtureHub');
      draft.poiSlice.pois.otherSite = createPoiNode(
        {
          id: 'otherSite',
          templateId: 'fixtureOpenSite',
          parentId: '0-0',
          regionPosition: { x: 400, y: 500 },
          details: { discovery: 'revealed' },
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
