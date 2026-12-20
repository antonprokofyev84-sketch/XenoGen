import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GAME_MINUTES_PER_REAL_SECOND } from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { synchronizeRegion } from '@/features/RegionMap/regionWorld';
import { useGameState } from '@/state/useGameState';
import { groupDestination } from '@/systems/region/groupMovement';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { configureGameRng, createSeededRng } from '@/systems/rolls/rng';
import type { GroupFleeManeuver } from '@/types/groupReaction.types';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';

const state = () => useGameState.getState();
const caravan = () => state().poiSlice.pois.fixtureCaravan as NonCellPoiNode;
const controller = () => new RegionController(createRegionSimulation(state()), synchronizeRegion);
const read = () => {
  while (state().interactionSlice.currentInteraction?.currentEntry)
    state().interactionSlice.actions.continueInteraction();
};

beforeEach(() => {
  configureGameRng({ mode: 'seeded', seed: 812 });
  useGameState.setState(useGameState.getInitialState(), true);
  state().characters.actions.resetProtagonist();
  state().world.actions.startNewGame();
  useGameState.setState(
    produce(state(), (draft) => {
      const poi = draft.poiSlice.pois.fixtureCaravan as NonCellPoiNode;
      // Bootstrap создал runtime стартового региона.
      const position = draft.world.regions['0-0']!.partyPosition;
      poi.regionPosition = { x: position.x + 20, y: position.y };
      // InitialWorldFactory создал awareness каравана из template с detection.
      poi.group!.awareness.observations[PLAYER_REGION_ACTOR_ID] = {
        priorityScore: 0,
        minutesLeft: 2,
        until: draft.world.currentTime + 60 * 60_000,
        reaction: 'cowardly',
        lastSeenAt: draft.world.currentTime,
        lastKnownPosition: { x: position.x - 100, y: position.y },
      };
      // Та же fixture имеет awareness; текущий курс хранится отдельно от наблюдения.
      poi.group!.awareness.maneuver = {
        type: 'flee',
        task: 'evade',
        waypoint: { x: position.x + 140, y: position.y + 30 },

        direction: { x: 1, y: 0 },
        followingEdge: true,
      };
    }),
  );
});
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Caught fleeing groups', () => {
  it.each(['neutral', 'unseen'] as const)(
    'changes knowledge only on explicit contact during NPC-only flight (%s player)',
    (playerState) => {
      useGameState.setState(
        produce(state(), (draft) => {
          const poi = draft.poiSlice.pois.fixtureCaravan as NonCellPoiNode;
          // beforeEach и bootstrap создали awareness каравана.
          const awareness = poi.group!.awareness;
          if (playerState === 'neutral')
            awareness.observations[PLAYER_REGION_ACTOR_ID].reaction = 'neutral';
          else delete awareness.observations[PLAYER_REGION_ACTOR_ID];
          awareness.observations.fixturePatrol = {
            priorityScore: 0,
            minutesLeft: 2,
            until: draft.world.currentTime + 60 * 60_000,
            lastSeenAt: draft.world.currentTime,
            lastKnownPosition: { x: 500, y: 600 },
            reaction: 'cowardly',
          };
          awareness.maneuver = {
            type: 'flee',
            task: 'evade',

            direction: { x: 1, y: 0 },
          };
        }),
      );
      const npcMemory = structuredClone(caravan().group?.awareness.observations.fixturePatrol);
      const prior = structuredClone(
        caravan().group?.awareness.observations[PLAYER_REGION_ACTOR_ID],
      );
      const instance = controller();
      instance.moveToPoi('fixtureCaravan');
      instance.confirmEntry();
      read();
      configureGameRng({ mode: 'seeded', seed: 33 });
      if (playerState === 'unseen') {
        state().interactionSlice.actions.performAction('fixture:groupSpeak');
        read();
      }
      state().interactionSlice.actions.performAction('fixture:partWays');
      let expected = 'neutral';
      if (playerState === 'unseen' && createSeededRng(33)() < 0.8) expected = 'cowardly';
      expect(caravan().group?.awareness.observations[PLAYER_REGION_ACTOR_ID]).toMatchObject({
        reaction: expected,
        until: state().world.currentTime + 60 * 60_000,
        lastKnownPosition: prior?.lastKnownPosition ?? state().world.regions['0-0']?.partyPosition,
      });
      expect(caravan().group?.awareness.observations.fixturePatrol).toEqual(npcMemory);
      const reopened = controller();
      reopened.togglePause();
      reopened.advance(0.1);
      expect(reopened.getSimulation().pois.fixtureCaravan.group?.awareness.maneuver.type).toBe(
        'flee',
      );
    },
  );
  it('preserves both observations on release and keeps fleeing from the other remembered threat', () => {
    useGameState.setState(
      produce(state(), (draft) => {
        const poi = draft.poiSlice.pois.fixtureCaravan as NonCellPoiNode;
        // Bootstrap и beforeEach создали awareness каравана с манёвром бегства.
        const awareness = poi.group!.awareness;
        awareness.observations.fixturePatrol = {
          priorityScore: 0,
          minutesLeft: 2,
          until: draft.world.currentTime + 60 * 60_000,
          lastSeenAt: draft.world.currentTime,
          lastKnownPosition: { x: 500, y: 600 },
          reaction: 'cowardly',
        };
        awareness.maneuver = {
          type: 'flee',
          task: 'evade',

          direction: { x: 1, y: 0 },
          followingEdge: true,
        };
      }),
    );
    const npcMemory = structuredClone(caravan().group?.awareness.observations.fixturePatrol);
    const instance = controller();
    instance.moveToPoi('fixtureCaravan');
    instance.confirmEntry();
    read();
    const position = caravan().regionPosition;
    state().interactionSlice.actions.performAction('fixture:partWays');
    expect(caravan().regionPosition).toEqual(position);
    expect(caravan().group?.awareness.observations.fixturePatrol).toEqual(npcMemory);
    expect(caravan().group?.awareness.maneuver).toMatchObject({
      type: 'flee',
      task: 'evade',

      direction: { x: 1, y: 0 },
      followingEdge: true,
    });
    const reopened = controller();
    reopened.togglePause();
    reopened.advance(1 / GAME_MINUTES_PER_REAL_SECOND);
    const poi = reopened.getSimulation().pois.fixtureCaravan;
    expect(poi.group?.awareness.maneuver).toMatchObject({
      type: 'flee',
      task: 'evade',
    });
    // У прямого ребёнка карты позиция задана placement; используем исходную точку после разговора.
    expect(Math.hypot(poi.position.x - 500, poi.position.y - 600)).toBeGreaterThan(
      Math.hypot(position!.x - 500, position!.y - 600),
    );
  });
  it('lets the faster player catch a fleeing group and enter its existing interaction', () => {
    useGameState.setState(
      produce(state(), (draft) => {
        const poi = draft.poiSlice.pois.fixtureCaravan as NonCellPoiNode;
        // Bootstrap создал карту, а placement прямого ребёнка — позицию каравана.
        const party = draft.world.regions['0-0']!.partyPosition;
        poi.regionPosition = { x: party.x + 150, y: party.y };
        // beforeEach places this mobile group in flight.
        poi.group!.awareness.maneuver = { type: 'flee', task: 'evade', direction: { x: 1, y: 0 } };
      }),
    );
    const instance = controller();
    instance.moveToPoi('fixtureCaravan');
    instance.advance(30);
    expect(instance.hud.getState()).toMatchObject({ paused: true, arrivedPoiId: 'fixtureCaravan' });
    expect(instance.getSimulation().pois.fixtureCaravan.position.x).toBeGreaterThan(838);
    instance.confirmEntry();
    expect(state().party.currentPartyPosition).toBe('fixtureCaravan');
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe('fixtureCaravan');
  });

  it('preserves independent steering memory through a map commit, inventory and overview', () => {
    const instance = controller();
    // beforeEach задаёт манёвр бегства этой fixture до создания снимка.
    const memory = instance.getSimulation().pois.fixtureCaravan.group?.awareness
      .maneuver as GroupFleeManeuver;
    // Bootstrap создал awareness каравана, beforeEach назначил манёвр бегства.
    const worldMemory = caravan().group!.awareness.maneuver as GroupFleeManeuver;
    expect(memory).toEqual(worldMemory);
    expect(memory.direction).not.toBe(worldMemory.direction);
    instance.navigate('characterDetails');
    state().ui.closeCharacterDetails();
    controller().navigate('strategicMap');
    state().ui.closeStrategicMap();
    expect(controller().getSimulation().pois.fixtureCaravan.group?.awareness.maneuver).toEqual(
      memory,
    );
  });

  it.each([false, true])(
    'holds the group without reviving expired knowledge on release (hour-long talk: %s)',
    (talk) => {
      // Изолируем выход из встречи от боя с подошедшим за час преследователем.
      state().poiSlice.actions.markPoiForRemoval('fixtureAggressiveGroup');
      state().poiSlice.actions.markPoiForRemoval('fixturePatrol');
      const instance = controller();
      instance.moveToPoi('fixtureCaravan');
      instance.confirmEntry();
      read();
      // Караван — прямой ребёнок региона с картой; placement гарантирует позицию.
      const position = { ...caravan().regionPosition! };
      const waypoint = (caravan().group?.awareness.maneuver as GroupFleeManeuver).waypoint;
      const prior = structuredClone(caravan().group?.awareness);
      if (talk) {
        state().interactionSlice.actions.performAction('fixture:groupTalk');
        read();
      }
      const changed = vi.fn();
      const unsubscribe = useGameState.subscribe(changed);
      state().interactionSlice.actions.performAction('fixture:partWays');
      unsubscribe();
      expect(changed).toHaveBeenCalledTimes(1);
      expect(caravan().regionPosition).toEqual(position);
      if (talk) {
        expect(caravan().group?.awareness.maneuver).not.toHaveProperty('waypoint');
        expect(caravan().group?.awareness.observations[PLAYER_REGION_ACTOR_ID]).toBeUndefined();
      } else {
        expect(caravan().group?.awareness).toEqual(prior);
      }
      const reopened = controller();
      expect(reopened.hud.getState().paused).toBe(true);
      reopened.advance(100);
      expect(caravan().regionPosition).toEqual(position);
      reopened.togglePause();
      reopened.advance(1 / GAME_MINUTES_PER_REAL_SECOND);
      const group = reopened.getSimulation().pois.fixtureCaravan;
      if (!talk) {
        expect(group.position.x).toBeGreaterThan(position.x);
        expect(groupDestination(group)).toEqual(waypoint);
      } else expect(groupDestination(group)).not.toEqual(waypoint);
    },
  );
});
