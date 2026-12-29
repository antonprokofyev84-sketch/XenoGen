import { produce } from 'immer';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';

import { FACTION_DEFINITIONS } from '@/data/initial/factions';
import { GAME_MINUTES_PER_REAL_SECOND } from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { synchronizeRegion } from '@/features/RegionMap/regionWorld';
import { placeStationaryGuards } from '@/features/RegionMap/testRegionGuards';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { createRegionActors } from '@/systems/region/actors';
import { advanceGroupAwareness } from '@/systems/region/groupAwareness';
import { prepareDetour } from '@/systems/region/groupMovement';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { testObservation } from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { markFixturePoiForRemoval, startRegionGame } from '@/systems/world/testRegionEntry';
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
  startRegionGame();
});
afterEach(() => configureGameRng({ mode: 'random' }));

function prepareNearbyPatrol() {
  update((draft) => {
    placeStationaryGuards(draft);
    const poi = draft.poiSlice.pois.fixturePatrol as NonCellPoiNode;
    // Bootstrap создал карту и начальный runtime патруля с autoDetect.
    poi.regionPosition = { ...draft.party.regionPosition };
    // Сценарий изолирует обнаружение на заранее заданном прямом участке.
    poi.group!.longTermGoal = { type: 'wander', waypoint: { x: 1500, y: 832 } };
    draft.world.currentTime += 4.9 * 60_000;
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
    sim.partyPosition = { x: 800, y: 1450 };
    // У патруля из bootstrap задаём гарантированный обход. Игрок уже ближе 100.
    Object.assign(runner.group!, { reputation: -100, groupReactionRules: { avoid: { max: 100 } } });
    sim.currentTime += 5 * 60_000;
    advanceGroupAwareness(sim, 5, sim.currentTime, { player: sim });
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
      poi.details.discoveryState = 'revealed';
      poi.regionPosition = { x: 20, y: 20 };
      // Bootstrap создаёт память патруля независимо от видимости.
      const awareness = poi.group!.awareness;
      awareness.observations[PLAYER_REGION_ACTOR_ID] = {
        priorityScore: 0,
        ...scriptedDecision('aggressive'),
        until: draft.world.currentTime + 3600000,
        lastSeenAt: draft.world.currentTime,
        lastKnownComposition: { headcount: 1, fighterPower: 1 },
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
      hint: 'Aggressive · Searching the area',
      relation: 'enemy',
      maneuver: 'pursue',
    });
    instance.advance(7.9);
    expect(
      instance.hud.getState().medallions.find((poi) => poi.id === 'fixturePatrol'),
    ).toMatchObject({
      hint: 'Aggressive · Patrolling',
      relation: 'enemy',
      maneuver: 'ordinary',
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
          until: draft.world.currentTime + 60 * 60_000,
          lastSeenAt: draft.world.currentTime,
          lastKnownComposition: { headcount: 1, fighterPower: 1 },
          lastKnownPosition: { x: 888, y: 832 },
          ...scriptedDecision('aggressive'),
        },
        fixtureCaravan: {
          priorityScore: 0,
          until: draft.world.currentTime + 60 * 60_000,
          lastSeenAt: draft.world.currentTime,
          lastKnownComposition: { headcount: 1, fighterPower: 1 },
          lastKnownPosition: { x: 500, y: 832 },
          ...scriptedDecision('aggressive'),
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
    markFixturePoiForRemoval('fixtureCowardlyGroup');
    expect(poi().group?.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(poi().group?.longTermGoal).not.toHaveProperty('waypoint');
    const next = controller();
    next.togglePause();
    next.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
    next.pause();
    expect(poi().group?.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(poi().group?.awareness.observations.fixtureCaravan.action).toBe('attack');
  });
  it('keeps the first turn around an obstacle in independent world and map copies', () => {
    const instance = controller();
    const sim = instance.getSimulation();
    const poi = sim.pois.fixturePatrol;
    // Начальная расстановка создаёт мобильный патруль.
    const group = poi.group!;
    poi.position = { x: 400, y: 800 };
    const destination = { x: 800, y: 800 };
    group.longTermGoal = { type: 'wander', waypoint: destination };
    group.awareness.observations.fixtureCaravan = testObservation(
      { x: 600, y: 800 },
      { intent: 'hostile', action: 'avoid' },
      { time: sim.currentTime },
    );
    prepareDetour(group.awareness, poi.position, destination, sim.size);
    const original = group.awareness.detour;
    assert.isDefined(original);
    expect(original.waypoint).toBeDefined();
    configureGameRng({ mode: 'seeded', seed: 37 });
    instance.navigate('strategicMap');
    state().ui.closeStrategicMap();
    const saved = patrol().group?.awareness.detour;
    const reopened = controller().getSimulation().pois.fixturePatrol.group?.awareness.detour;
    assert.isDefined(saved);
    expect(saved).toEqual(original);
    expect(saved.waypoint).not.toBe(original.waypoint);
    assert.isDefined(reopened);
    expect(reopened).toEqual(saved);
    expect(reopened.waypoint).not.toBe(saved.waypoint);
    expect(reopened.destination).not.toBe(saved.destination);
    expect(gameRng()).toBe(createSeededRng(37)());
  });

  it('commits several pair memories and keeps independent copies through inventory and overview', () => {
    configureGameRng({ mode: 'seeded', seed: 2 });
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
    assert.isDefined(awareness);
    expect(awareness.observations.fixtureCowardlyGroup.action).toBe('attack');
    expect(awareness.observations[PLAYER_REGION_ACTOR_ID].action).toBe('attack');
    expect(awareness.maneuver.type).toBe('pursue');
    expect(poi().group?.longTermGoal).not.toHaveProperty('waypoint');
    expect(awareness.observations[PLAYER_REGION_ACTOR_ID].lastSeenAt).toBe(
      state().world.currentTime,
    );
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
      headcount: 3,
      fighterPower: 4 ** (3 / 9),
      prosperity: 3,
    });
    expect(actors.fixtureCowardlyGroup).toMatchObject({
      faction: 'scavengers',
      headcount: 1,
      fighterPower: 4 ** (3 / 9),
      prosperity: 3,
    });
    expect(sim.pois.fixtureCaravan.discoveryDifficulty).toBe(13);
    expect(actors.fixtureStealthGroup).toMatchObject({
      discoveryDifficulty: 100,
      faction: 'independents',
      headcount: 1,
      fighterPower: 4 ** (3 / 9),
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
            until: draft.world.currentTime + 60 * 60_000,
            lastSeenAt: draft.world.currentTime,
            lastKnownComposition: { headcount: 1, fighterPower: 1 },
            lastKnownPosition: { x: 800, y: 800 },
            ...scriptedDecision('aggressive'),
          },
        ]),
      );
    });
    markFixturePoiForRemoval('fixtureCowardlyGroup');
    const poi = state().poiSlice.pois.fixtureAggressiveGroup as NonCellPoiNode;
    expect(poi.group?.awareness.observations.fixtureCowardlyGroup).toBeUndefined();
    expect(poi.group?.awareness.observations.fixtureCaravan.action).toBe('attack');
    expect(createRegionSimulation(state()).pois.fixtureCowardlyGroup).toBeUndefined();
  });
  it('stores reputation separately and shares the faction reaction rules', () => {
    expect(state().factions.reputationById.raiders).toBe(-50);
    state().factions.actions.changeReputation('raiders', 20);
    expect(state().factions.reputationById.raiders).toBe(-30);
    expect(FACTION_DEFINITIONS.raiders.initialReputation).toBe(-50);
    const sim = createRegionSimulation(state());
    expect(sim.pois.fixturePatrol.group?.groupReactionRules).toBe(
      FACTION_DEFINITIONS.raiders.groupReactionRules,
    );
    expect(sim.pois.fixturePatrol.group?.reputation).toBe(-30);
    expect(sim.pois.fixtureCaravan.group?.groupReactionRules).toBe(
      FACTION_DEFINITIONS.traders.groupReactionRules,
    );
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
    const marker = instance.hud.getState().medallions.find((poi) => poi.id === 'fixturePatrol');
    expect(marker).toMatchObject({
      hint: expect.stringMatching(/^Aggressive · /),
      relation: 'enemy',
    });
    instance.navigate('characterDetails');
    unsubscribe();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(state().world.currentTime).toBe(time + 6000);
    const { group } = patrol();
    assert.isDefined(group);
    const awareness = structuredClone(group.awareness);
    expect(awareness.observations[PLAYER_REGION_ACTOR_ID].until).toBe(time + 6000 + 60 * 60_000);
    state().ui.closeCharacterDetails();
    const next = controller();
    expect(next.hud.getState().medallions.find((poi) => poi.id === 'fixturePatrol')).toEqual(
      marker,
    );
    next.navigate('strategicMap');
    state().ui.closeStrategicMap();
    expect(patrol().group?.awareness).toEqual(awareness);
    const reopened = controller();
    const current = reopened.getSimulation().pois.fixturePatrol.group?.awareness;
    expect(current).toEqual(awareness);
    expect(current).not.toBe(patrol().group?.awareness);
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
      const { observations } = (draft.poiSlice.pois.fixturePatrol as NonCellPoiNode).group!
        .awareness;
      const alert = observations[PLAYER_REGION_ACTOR_ID];
      observations[PLAYER_REGION_ACTOR_ID] = { ...alert, action: 'neutral' };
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
    const hud = controller().hud.getState();
    expect(hud.medallions.find((poi) => poi.id === 'fixturePatrol')?.hint).toBe('Roaming');
    expect(hud.paused).toBe(true);
  });
});
