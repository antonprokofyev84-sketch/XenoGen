import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FACTION_DEFINITIONS } from '@/data/initial/factions';
import { REACTION_PROFILES } from '@/data/initial/reactionProfiles';
import { GAME_MINUTES_PER_REAL_SECOND } from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { synchronizeRegion } from '@/features/RegionMap/regionWorld';
import { placeStationaryGuards } from '@/features/RegionMap/testRegionGuards';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { createRegionActors } from '@/systems/region/actors';
import { advanceGroupAwareness } from '@/systems/region/groupAwareness';
import { resolveGroupPresentation } from '@/systems/region/groupPresentation';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';

const state = () => useGameState.getState();
const patrol = () => state().poiSlice.pois.fixturePatrol as NonCellPoiNode;
const update = (operation: (draft: StoreState) => void) =>
  useGameState.setState(produce(state(), operation));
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
});
afterEach(() => configureGameRng({ mode: 'random' }));

function prepareNearbyPatrol() {
  update((draft) => {
    placeStationaryGuards(draft);
    const poi = draft.poiSlice.pois.fixturePatrol as NonCellPoiNode;
    // Bootstrap создал карту и начальный runtime патруля с detection.
    poi.regionPosition = { ...draft.world.regions['0-0']!.partyPosition };
    // Сценарий изолирует обнаружение на заранее заданном прямом участке.
    poi.group!.longTermGoal = { type: 'wander', waypoint: { x: 1500, y: 832 } };
    // InitialWorldFactory создал awareness патруля; первая проверка через короткий участок.
    poi.group!.awareness.searchMinutesLeft = 0.1;
    // Bootstrap создал память этой мобильной группы.
    (draft.poiSlice.pois.fixtureCaravan as NonCellPoiNode).group!.longTermGoal = {
      type: 'wander',
      waypoint: {
        x: 1600,
        y: 560,
      },
    };
  });
  let seed = 0;
  while (createSeededRng(seed)() <= 0.8) seed++;
  configureGameRng({ mode: 'seeded', seed });
}

describe('Awareness persistence and world transactions', () => {
  it('detects the party nearby but not across the valley, then resumes patrol after fleeing', () => {
    const sim = createRegionSimulation(state());
    const hunter = sim.pois.fixtureAggressiveGroup;
    const runner = sim.pois.fixtureCowardlyGroup;
    sim.pois = { hunter, runner };
    hunter.position = { x: 800, y: 800 };
    runner.position = { x: 800, y: 1536 };
    sim.partyPosition = { x: 800, y: 1336 };
    sim.currentTime += 5 * 60_000;
    advanceGroupAwareness(sim.pois, 5, sim.currentTime, sim);
    expect(hunter.group?.awareness.observations.$player).toBeUndefined();
    expect(runner.group?.awareness.maneuver.type).toBe('flee');

    sim.partyPosition = { x: 100, y: 100 };
    const instance = new RegionController(sim, synchronizeRegion);
    instance.togglePause();
    instance.advance(5.1);
    expect(runner.group?.awareness.maneuver.type).toBe('ordinary');
    expect(runner.group?.longTermGoal).toMatchObject({
      type: 'patrol',
      waypoint: expect.anything(),
    });
    const y = runner.position.y;
    instance.advance(1);
    expect(runner.position.y).toBeLessThan(y);
  });

  it('publishes the search and its expiry without new sightings or clearing the ring', () => {
    update((draft) => {
      placeStationaryGuards(draft);
      const poi = draft.poiSlice.pois.fixturePatrol as NonCellPoiNode;
      poi.details.discovery = 'revealed';
      poi.regionPosition = { x: 20, y: 20 };
      // Bootstrap создаёт память патруля независимо от видимости.
      const awareness = poi.group!.awareness;
      awareness.observations[PLAYER_REGION_ACTOR_ID] = {
        priorityScore: 0,
        reaction: 'aggressive',
        minutesLeft: 2,
        until: draft.world.currentTime + 3600000,
        lastSeenAt: draft.world.currentTime,
        lastKnownPosition: { ...poi.regionPosition },
      };
      awareness.maneuver = {
        type: 'pursue',
        task: 'moveToLastKnown',
        targetId: PLAYER_REGION_ACTOR_ID,
      };
    });
    const instance = controller();
    instance.togglePause();
    instance.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
    expect(
      instance.hud.getState().medallions.find((poi) => poi.id === 'fixturePatrol'),
    ).toMatchObject({
      state: 'aggressive',
      activity: 'Searching the area',
    });
    instance.advance(7.9);
    expect(
      instance.hud.getState().medallions.find((poi) => poi.id === 'fixturePatrol'),
    ).toMatchObject({
      state: 'aggressive',
      activity: 'Patrolling',
    });
  });
  it('retains the chosen NPC pursuit through reopening and waits for fresh observation after removal', () => {
    update((draft) => {
      const poi = draft.poiSlice.pois.fixtureAggressiveGroup as NonCellPoiNode;
      // Bootstrap создаёт awareness реагирующей демонстрационной группы.
      const awareness = poi.group!.awareness;
      awareness.observations = {
        fixtureCowardlyGroup: {
          priorityScore: 0,
          minutesLeft: 2,
          until: draft.world.currentTime + 60 * 60_000,
          lastSeenAt: draft.world.currentTime,
          lastKnownPosition: { x: 888, y: 832 },
          reaction: 'aggressive',
        },
        fixtureCaravan: {
          priorityScore: 0,
          minutesLeft: 2,
          until: draft.world.currentTime + 60 * 60_000,
          lastSeenAt: draft.world.currentTime,
          lastKnownPosition: { x: 500, y: 832 },
          reaction: 'aggressive',
        },
      };
      awareness.maneuver = {
        type: 'pursue',
        task: 'moveToLastKnown',
        targetId: 'fixtureCowardlyGroup',
      };
    });
    const moving = controller();
    moving.togglePause();
    moving.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
    moving.pause();
    moving.navigate('characterDetails');
    state().ui.closeCharacterDetails();
    controller().navigate('strategicMap');
    state().ui.closeStrategicMap();
    const poi = () => state().poiSlice.pois.fixtureAggressiveGroup as NonCellPoiNode;
    expect(poi().group?.awareness.maneuver).toEqual({
      type: 'pursue',
      task: 'moveToLastKnown',
      targetId: 'fixtureCowardlyGroup',
    });
    expect(poi().group?.longTermGoal).not.toHaveProperty('waypoint');
    state().poiSlice.actions.markPoiForRemoval('fixtureCowardlyGroup');
    expect(poi().group?.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(poi().group?.longTermGoal).not.toHaveProperty('waypoint');
    const next = controller();
    next.togglePause();
    next.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
    next.pause();
    expect(poi().group?.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(poi().group?.awareness.observations.fixtureCaravan.reaction).toBe('aggressive');
  });
  it('commits several pair memories and keeps independent copies and timers through inventory and overview', () => {
    update((draft) => {
      placeStationaryGuards(draft);
      // Оба наблюдаемых отряда попадают во внутренний круг за один поиск.
      (draft.poiSlice.pois.fixtureCowardlyGroup as NonCellPoiNode).regionPosition = {
        x: 488,
        y: 700,
      };
    });
    const instance = controller();
    instance.togglePause();
    instance.advance(5 / GAME_MINUTES_PER_REAL_SECOND);
    instance.pause();
    instance.navigate('characterDetails');
    state().ui.closeCharacterDetails();
    const poi = () => state().poiSlice.pois.fixtureAggressiveGroup as NonCellPoiNode;
    const awareness = structuredClone(poi().group?.awareness);
    expect(awareness?.observations.fixtureCowardlyGroup.reaction).toBe('aggressive');
    expect(awareness?.observations[PLAYER_REGION_ACTOR_ID].reaction).toBe('aggressive');
    expect(awareness?.maneuver.type).toBe('pursue');
    expect(poi().group?.longTermGoal).not.toHaveProperty('waypoint');
    expect(awareness?.searchMinutesLeft).toBeCloseTo(5);
    const reopened = controller();
    const memory = reopened.getSimulation().pois.fixtureAggressiveGroup.group?.awareness;
    expect(memory).toEqual(awareness);
    expect(memory?.observations.fixtureCowardlyGroup.lastKnownPosition).not.toBe(
      poi().group?.awareness.observations.fixtureCowardlyGroup.lastKnownPosition,
    );
    reopened.navigate('characterDetails');
    state().ui.closeCharacterDetails();
    controller().navigate('strategicMap');
    state().ui.closeStrategicMap();
    expect(poi().group?.awareness).toEqual(awareness);
    const sim = createRegionSimulation(state());
    const actors = createRegionActors(sim.pois);
    expect(actors.fixtureAggressiveGroup).toMatchObject({
      faction: 'raiders',
      power: 3 * 4 ** (3 / 9),
      prosperity: 3,
    });
    expect(actors.fixtureCowardlyGroup).toMatchObject({
      faction: 'scavengers',
      power: 4 ** (3 / 9),
      prosperity: 3,
    });
    expect(sim.pois.fixtureCaravan.discoveryDifficulty).toBe(13);
    expect(actors.fixtureStealthGroup).toMatchObject({
      discoveryDifficulty: 100,
      faction: 'independents',
      power: 4 ** (3 / 9),
      prosperity: 3,
    });
  });
  it('forgets a removed NPC atomically without clearing other pair memories', () => {
    update((draft) => {
      const poi = draft.poiSlice.pois.fixtureAggressiveGroup as NonCellPoiNode;
      // Bootstrap создал awareness реагирующей демонстрационной группы.
      poi.group!.awareness.observations = Object.fromEntries(
        ['fixtureCowardlyGroup', 'fixtureCaravan'].map((id) => [
          id,
          {
            priorityScore: 0,
            minutesLeft: 2,
            until: draft.world.currentTime + 60 * 60_000,
            lastSeenAt: draft.world.currentTime,
            lastKnownPosition: { x: 800, y: 800 },
            reaction: 'aggressive' as const,
          },
        ]),
      );
    });
    state().poiSlice.actions.markPoiForRemoval('fixtureCowardlyGroup');
    const poi = state().poiSlice.pois.fixtureAggressiveGroup as NonCellPoiNode;
    expect(poi.group?.awareness.observations.fixtureCowardlyGroup).toBeUndefined();
    expect(poi.group?.awareness.observations.fixtureCaravan.reaction).toBe('aggressive');
    expect(createRegionSimulation(state()).pois.fixtureCowardlyGroup).toBeUndefined();
  });
  it('initializes faction reputation as mutable runtime without copying profile metadata', () => {
    expect(state().factions.reputationById.raiders).toBe(-50);
    state().factions.actions.changeReputation('raiders', 20);
    expect(state().factions.reputationById.raiders).toBe(-30);
    expect(FACTION_DEFINITIONS.raiders.initialReputation).toBe(-50);
    const sim = createRegionSimulation(state());
    expect(sim.pois.fixturePatrol.group?.profile).toBe(REACTION_PROFILES.raiders);
    expect(sim.pois.fixturePatrol.group?.reputation).toBe(-30);
    expect(sim.pois.fixtureCaravan.group?.profile).toBe(REACTION_PROFILES.cautious);
  });
  it('commits detection, alert and elapsed time once, then preserves them through inventory and overview', () => {
    prepareNearbyPatrol();
    const instance = controller();
    const time = state().world.currentTime;
    const changed = vi.fn();
    const unsubscribe = useGameState.subscribe(changed);
    instance.togglePause();
    instance.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
    expect(changed).not.toHaveBeenCalled();
    expect(
      instance.hud.getState().medallions.find((poi) => poi.id === 'fixturePatrol')?.state,
    ).toBe('aggressive');
    instance.navigate('characterDetails');
    unsubscribe();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(state().world.currentTime).toBe(time + 6000);
    expect(patrol().group?.awareness.observations[PLAYER_REGION_ACTOR_ID]?.until).toBe(
      time + 6000 + 60 * 60_000,
    );
    const awareness = structuredClone(patrol().group?.awareness);
    expect(resolveGroupPresentation(patrol().details.discovery, patrol().group)?.state).not.toBe(
      'ordinary',
    );
    state().ui.closeCharacterDetails();
    const next = controller();
    next.navigate('strategicMap');
    state().ui.closeStrategicMap();
    expect(patrol().group?.awareness).toEqual(awareness);
    const reopened = controller();
    expect(reopened.getSimulation().pois.fixturePatrol.group?.awareness).toEqual(awareness);
    expect(reopened.getSimulation().pois.fixturePatrol.group?.awareness).not.toBe(
      patrol().group?.awareness,
    );
    configureGameRng({ mode: 'seeded', seed: 44 });
    reopened.pause();
    expect(gameRng()).toBe(createSeededRng(44)());
  });
  it('expires the held speaker alert during a conversation without advancing its position', () => {
    prepareNearbyPatrol();
    const instance = controller();
    instance.togglePause();
    instance.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
    instance.navigate('strategicMap');
    state().ui.closeStrategicMap();
    update((draft) => {
      // Успешное наблюдение предыдущего шага создало запись игрока; выбираем мирный разговор.
      (draft.poiSlice.pois.fixturePatrol as NonCellPoiNode).group!.awareness.observations[
        PLAYER_REGION_ACTOR_ID
      ].reaction = 'neutral';
    });
    const visitor = controller();
    const position = patrol().regionPosition;
    visitor.moveToPoi('fixturePatrol');
    visitor.confirmEntry();
    read();
    expect(state().party.currentPartyPosition).toBe('fixturePatrol');
    const time = state().world.currentTime;
    state().interactionSlice.actions.performAction('fixture:groupTalk');
    read();
    state().interactionSlice.actions.performAction('fixture:partWays');
    expect(state().world.currentTime).toBe(time + 60 * 60_000);
    expect(patrol().regionPosition).toEqual(position);
    expect(patrol().group?.awareness.observations[PLAYER_REGION_ACTOR_ID]).toBeUndefined();
    expect(resolveGroupPresentation(patrol().details.discovery, patrol().group)?.state).toBe(
      'ordinary',
    );
    expect(controller().hud.getState().paused).toBe(true);
  });
});
