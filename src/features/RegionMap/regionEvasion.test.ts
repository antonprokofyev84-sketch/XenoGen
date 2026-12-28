import { produce } from 'immer';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  GAME_MINUTES_PER_REAL_SECOND,
  GROUP_SAFE_DISTANCE,
  GROUP_THREAT_GRACE_MINUTES,
  GROUP_WITHDRAW_MINUTES,
} from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { synchronizeRegion } from '@/features/RegionMap/regionWorld';
import { useGameState } from '@/state/useGameState';
import { noticePlayerByGroup } from '@/systems/region/groupEncounters';
import { groupDestination } from '@/systems/region/groupMovement';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { regionDistance } from '@/systems/region/movement';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { expectMobilePoi } from '@/systems/region/testGroup';
import { advance } from '@/systems/region/testGroupContact';
import { configureGameRng } from '@/systems/rolls/rng';
import { markFixturePoiForRemoval, startRegionGame } from '@/systems/world/testRegionEntry';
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
  startRegionGame();
  useGameState.setState(
    produce(state(), (draft) => {
      const poi = draft.poiSlice.pois.fixtureCaravan as NonCellPoiNode;
      // Bootstrap создал runtime стартового региона.
      const position = draft.world.regions['0-0']!.partyPosition;
      poi.regionPosition = { x: position.x + 20, y: position.y };
      // InitialWorldFactory создал awareness каравана из template с autoDetect.
      poi.group!.awareness.observations[PLAYER_REGION_ACTOR_ID] = {
        priorityScore: 0,
        until: draft.world.currentTime + 60 * 60_000,
        ...scriptedDecision('cowardly'),
        lastSeenAt: draft.world.currentTime,
        lastKnownComposition: { headcount: 1, fighterPower: 1 },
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
  it.each([false, true])(
    'keeps a scripted escape across sightings and safe distance (prior contact=%s)',
    (known) => {
      useGameState.setState((draft) => {
        const poi = draft.poiSlice.pois.fixtureCowardlyGroup as NonCellPoiNode;
        poi.regionPosition = { x: 600, y: 800 };
        // Bootstrap создал регион размещения отряда.
        draft.world.regions[poi.rootCellId]!.partyPosition = { x: 620, y: 800 };
        if (known) noticePlayerByGroup(draft, poi);
        noticePlayerByGroup(draft, poi, 'cowardly');
      });
      const sim = createRegionSimulation(state());
      const { fixtureCowardlyGroup: npc } = sim.pois;
      sim.pois = { fixtureCowardlyGroup: npc };
      // fixtureCowardlyGroup — мобильный отряд стартового региона.
      const group = npc.group!;
      group.scout = { strength: 1000, innerRadius: 400, outerRadius: 500 };
      const { observations } = group.awareness;
      expect(observations.$player.intent).toBe(known ? 'neutral' : null);
      advance(sim, 2);
      expect(observations.$player.threat).toBe('scripted');
      advance(sim, 4);
      expect(regionDistance(npc.position, sim.partyPosition)).toBeGreaterThan(GROUP_SAFE_DISTANCE);
      expect(observations.$player.lastSeenAt).toBe(sim.currentTime);
      expect(group.awareness.maneuver).toMatchObject({ type: 'flee', task: 'evade' });
      sim.partyPosition = { x: 1500, y: 800 };
      advance(sim, GROUP_THREAT_GRACE_MINUTES + GROUP_WITHDRAW_MINUTES);
      expect(group.awareness.maneuver.type).toBe('ordinary');
    },
  );

  it.each([false, true])(
    'cancels flight from the player on an explicit change (other threat=%s)',
    (otherThreat) => {
      useGameState.setState(
        produce(state(), (draft) => {
          const poi = draft.poiSlice.pois.fixtureCaravan as NonCellPoiNode;
          // beforeEach создал память о бегстве от игрока.
          const { observations } = poi.group!.awareness;
          const player = observations.$player;
          Object.assign(player, {
            intent: 'neutral',
            action: 'neutral',
            chaseResponse: 'flee',
            threat: 'proximity',
          });
          if (otherThreat)
            observations.fixturePatrol = { ...player, lastKnownPosition: { x: 500, y: 600 } };
          noticePlayerByGroup(draft, poi, 'neutral');
        }),
      );
      const awareness = caravan().group?.awareness;
      expect(awareness?.observations.$player).toMatchObject({
        intent: 'neutral',
        action: 'neutral',
      });
      expect(awareness?.observations.$player.chaseResponse).toBeUndefined();
      expect(awareness?.observations.$player.threat).toBeUndefined();
      expect(awareness?.maneuver.type).toBe(otherThreat ? 'flee' : 'ordinary');
    },
  );

  it.each(['neutral', 'unseen'] as const)(
    'changes knowledge only on explicit contact during NPC-only flight (%s player)',
    (playerState) => {
      useGameState.setState(
        produce(state(), (draft) => {
          const poi = draft.poiSlice.pois.fixtureCaravan as NonCellPoiNode;
          // beforeEach и bootstrap создали awareness каравана.
          const awareness = poi.group!.awareness;
          if (playerState === 'neutral')
            Object.assign(
              awareness.observations[PLAYER_REGION_ACTOR_ID],
              scriptedDecision('neutral'),
            );
          else delete awareness.observations[PLAYER_REGION_ACTOR_ID];
          awareness.observations.fixturePatrol = {
            priorityScore: 0,
            until: draft.world.currentTime + 60 * 60_000,
            lastSeenAt: draft.world.currentTime,
            lastKnownComposition: { headcount: 1, fighterPower: 1 },
            lastKnownPosition: { x: 500, y: 600 },
            ...scriptedDecision('cowardly'),
          };
          awareness.maneuver = {
            type: 'flee',
            task: 'evade',

            direction: { x: 1, y: 0 },
          };
        }),
      );
      const { group } = caravan();
      assert.isDefined(group);
      const { observations } = group.awareness;
      const npcMemory = structuredClone(observations.fixturePatrol);
      const prior = structuredClone(observations[PLAYER_REGION_ACTOR_ID]);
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
      expect(caravan().group?.awareness.observations[PLAYER_REGION_ACTOR_ID]).toMatchObject({
        action: 'neutral',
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
          until: draft.world.currentTime + 60 * 60_000,
          lastSeenAt: draft.world.currentTime,
          lastKnownComposition: { headcount: 1, fighterPower: 1 },
          lastKnownPosition: { x: 500, y: 600 },
          ...scriptedDecision('cowardly'),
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
      markFixturePoiForRemoval('fixtureAggressiveGroup');
      markFixturePoiForRemoval('fixturePatrol');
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
      const sim = reopened.getSimulation();
      const group = expectMobilePoi(sim, 'fixtureCaravan');
      if (!talk) {
        expect(group.position.x).toBeGreaterThan(position.x);
        expect(groupDestination(group, sim.activeBattles)).toEqual(waypoint);
      } else expect(groupDestination(group, sim.activeBattles)).not.toEqual(waypoint);
    },
  );
});
