import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RegionController } from '@/features/RegionMap/RegionController';
import { synchronizeRegion } from '@/features/RegionMap/regionWorld';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { prepareGroupMovement } from '@/systems/region/groupMovement';
import { regionPoiPresentation } from '@/systems/region/groupPresentation';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import {
  markFixturePoiForRemoval,
  setFixtureRegionTime,
  startRegionGame,
} from '@/systems/world/testRegionEntry';
import type { NonCellPoiNode } from '@/types/worldNode.types';

const state = () => useGameState.getState();
const patrol = () => state().poiSlice.pois.fixturePatrol as NonCellPoiNode;
function patrolMarker() {
  const { pois, activeBattles } = createRegionSimulation(state());
  return regionPoiPresentation(pois, activeBattles).medallions.find(
    ({ id }) => id === 'fixturePatrol',
  );
}
const update = (operation: (draft: StoreState) => void) =>
  useGameState.setState(produce(state(), operation));
beforeEach(() => {
  startRegionGame();
});
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Patrol world persistence', () => {
  it('copies the patrol goal and pending point through commits, inventory and overview', () => {
    const sim = createRegionSimulation(state());
    prepareGroupMovement(sim);
    // Fixture patrol is a mobile group initialized by bootstrap.
    const goal = sim.pois.fixturePatrol.group!.longTermGoal;
    expect(goal).toMatchObject({
      type: 'patrol',
      radius: 220,
      anchor: { type: 'poi', poiId: 'fixtureHub' },
    });
    expect(goal).toHaveProperty('waypoint');
    state().world.actions.synchronizeRegion(sim);
    expect(patrol().group?.longTermGoal).toEqual(goal);
    expect(patrol().group?.longTermGoal).not.toBe(goal);
    const instance = new RegionController(createRegionSimulation(state()), synchronizeRegion);
    instance.navigate('characterDetails');
    state().ui.closeCharacterDetails();
    const next = new RegionController(createRegionSimulation(state()), synchronizeRegion);
    next.navigate('strategicMap');
    configureGameRng({ mode: 'seeded', seed: 71 });
    state().ui.closeStrategicMap();
    expect(patrol().group?.longTermGoal).toEqual(goal);
    expect(gameRng()).toBe(createSeededRng(71)());
  });

  it.each([false, true])(
    'loses its anchor atomically while pursuing=%s without losing the tactical leg',
    (pursuing) => {
      update((draft) => {
        const poi = draft.poiSlice.pois.fixturePatrol as NonCellPoiNode;
        // The fixture patrol has a mobile runtime from bootstrap.
        const group = poi.group!;
        group.longTermGoal = {
          type: 'patrol',
          radius: 100,
          anchor: { type: 'poi', poiId: 'fixtureRegionWorkshop' },
          waypoint: { x: 330, y: 656 },
        };
        const awareness = group.awareness;
        if (pursuing) {
          awareness.observations.fixtureCaravan = {
            priorityScore: 0,
            ...scriptedDecision('aggressive'),
            lastKnownComposition: { headcount: 1, fighterPower: 1 },
            lastKnownPosition: { x: 960, y: 560 },
            lastSeenAt: draft.world.currentTime,
            until: draft.world.currentTime + 600000,
          };
          awareness.maneuver = {
            type: 'pursue',
            targetId: 'fixtureCaravan',
            task: 'searchArea',
            until: draft.world.currentTime + 600000,
            waypoint: { x: 900, y: 500 },
          };
        }
      });
      const before = patrol();
      const changed = vi.fn();
      const unsubscribe = useGameState.subscribe(changed);
      markFixturePoiForRemoval('fixtureRegionWorkshop');
      unsubscribe();
      expect(changed).toHaveBeenCalledTimes(1);
      expect(patrol().group?.longTermGoal).toEqual({ type: 'wander' });
      expect(patrol().details).toEqual(before.details);
      expect(patrol().regionPosition).toEqual(before.regionPosition);
      expect(patrol().group?.awareness).toEqual(before.group?.awareness);
      const { pois } = createRegionSimulation(state());
      expect(pois.fixtureRegionWorkshop).toBeUndefined();
      expect(pois.fixturePatrol.group?.longTermGoal).toEqual({ type: 'wander' });
      expect(pois.fixturePatrol.group).not.toHaveProperty('movement');
      expect(patrolMarker()?.hint).toBe(pursuing ? 'Searching the area' : 'Roaming');
    },
  );

  it('loses its anchor at the midnight tick after the final minute of patrol', () => {
    setFixtureRegionTime(new Date('2069-05-10T23:59:00').getTime());
    update((draft) => {
      const poi = draft.poiSlice.pois.fixturePatrol as NonCellPoiNode;
      // The fixture patrol has a mobile runtime from bootstrap.
      poi.group!.longTermGoal = {
        type: 'patrol',
        radius: 0,
        anchor: { type: 'poi', poiId: 'fixtureRegionWorkshop' },
      };
      (draft.poiSlice.pois.fixtureRegionWorkshop as NonCellPoiNode).details.lifetimeDaysLeft = 1;
    });
    state().world.actions.changeTime(1);
    expect(state().poiSlice.pois.fixtureRegionWorkshop).toBeUndefined();
    expect(patrol().group?.longTermGoal).toEqual({ type: 'wander' });
    expect(createRegionSimulation(state()).pois.fixturePatrol.group?.longTermGoal).toEqual({
      type: 'wander',
    });
  });

  it('shows a zero-radius post and preserves unknown group privacy', () => {
    update((draft) => {
      // The fixture patrol has a mobile runtime from bootstrap.
      (draft.poiSlice.pois.fixturePatrol as NonCellPoiNode).group!.longTermGoal = {
        type: 'patrol',
        anchor: { type: 'point', position: { x: 1136, y: 1104 } },
        radius: 0,
      };
    });
    expect(patrolMarker()?.hint).toBe('Guarding a post');
    update((draft) => {
      (draft.poiSlice.pois.fixturePatrol as NonCellPoiNode).details.discoveryState = 'unknown';
    });
    expect(patrolMarker()).toEqual({
      id: 'fixturePatrol',
      templateId: 'fixturePatrol',
      discoveryState: 'unknown',
    });
  });
});
