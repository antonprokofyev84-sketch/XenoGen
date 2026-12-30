import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VALLEY_EAST_GATE } from '@/data/initial/fixtures/regions.fixture';
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import {
  GAME_MINUTES_PER_REAL_SECOND,
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
} from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { synchronizeRegion } from '@/features/RegionMap/regionWorld';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { createPoiNode } from '@/systems/world/initialWorldFactory';
import {
  markFixturePoiForRemoval,
  setFixtureRegionTime,
  startRegionGame,
} from '@/systems/world/testRegionEntry';
import type { CellNode, NonCellPoiNode } from '@/types/worldNode.types';

const state = () => useGameState.getState();
const update = (operation: (draft: StoreState) => void) =>
  useGameState.setState(produce(state(), operation));
const caravan = () => state().poiSlice.pois.fixtureCaravan as NonCellPoiNode;
const controller = () => new RegionController(createRegionSimulation(state()), synchronizeRegion);
const read = () => {
  while (state().interactionSlice.currentInteraction?.currentEntry)
    state().interactionSlice.actions.continueInteraction();
};

beforeEach(() => {
  startRegionGame();
});
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Mobile encounters and world synchronization', () => {
  it.each([812, 71, 99])(
    'offers the moving group again immediately after declining at diagonal contact (seed %i)',
    (seed) => {
      configureGameRng({ mode: 'seeded', seed });
      const instance = controller();
      instance.moveToPoi('fixtureCaravan');
      instance.advance(300);
      const time = state().world.currentTime;
      instance.declineEntry();
      instance.moveToPoi('fixtureCaravan');
      expect(instance.hud.getState()).toMatchObject({
        paused: true,
        arrivedPoiId: 'fixtureCaravan',
      });
      expect(state().world.currentTime).toBe(time);
    },
  );
  it.each([
    [71, 'fixtureCaravan'],
    [8, 'fixtureCaravan:observe'],
  ] as const)(
    'reveals the moving group and enters its encounter atomically for seed %i',
    (seed, frameId) => {
      configureGameRng({ mode: 'seeded', seed });
      const instance = controller();
      instance.moveToPoi('fixtureCaravan');
      instance.advance(300);
      expect(instance.hud.getState()).toMatchObject({
        paused: true,
        arrivedPoiId: 'fixtureCaravan',
        target: null,
      });
      expect(caravan().details.discoveryState).toBe('unknown');
      expect(instance.getSimulation().pois.fixtureCaravan.discoveryState).toBe('revealed');
      const changes = vi.fn();
      const unsubscribe = useGameState.subscribe(changes);
      instance.confirmEntry();
      unsubscribe();
      expect(changes).toHaveBeenCalledTimes(1);
      expect(state().party.currentPartyPosition).toBe('fixtureCaravan');
      expect(caravan().details.discoveryState).toBe('revealed');
      expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe(frameId);
    },
  );

  it('holds the speaking caravan while another group advances through an hour of conversation, then resumes its old waypoint', () => {
    // Isolate travel from other groups whose observation can change the speaker's task.
    for (const id of ['fixtureAggressiveGroup', 'fixtureCowardlyGroup', 'fixturePatrol'])
      markFixturePoiForRemoval(id);
    update((draft) => {
      const poi = draft.poiSlice.pois.fixtureCaravan as NonCellPoiNode;
      // Bootstrap создал регион; ставим выбранную группу в контакт на паузе.
      poi.regionPosition = { ...draft.party.regionPosition };
      // Bootstrap создал память этой мобильной группы.
      poi.group!.longTermGoal = { type: 'wander', waypoint: { x: 1500, y: 832 } };
      // Мирный разговор сохраняет обычный waypoint; реакцию открытого разговора проверяют встречи.
      poi.group!.awareness.observations.$player = {
        priorityScore: 0,
        until: draft.world.currentTime + 60 * 60_000,
        lastSeenAt: draft.world.currentTime,
        lastKnownComposition: { headcount: 1, fighterPower: 1 },
        lastKnownPosition: { ...poi.regionPosition },
        ...scriptedDecision('neutral'),
      };
      const other = createPoiNode(
        {
          id: 'otherCaravan',
          templateId: 'fixtureCaravan',
          parentId: '0-0',
          regionPosition: { x: 100, y: 100 },
          details: { discoveryState: 'revealed' },
        },
        draft.poiSlice.pois['0-0'] as CellNode,
        POI_TEMPLATES.fixtureCaravan,
      );
      // Bootstrap создал память этой мобильной группы.
      other.group!.longTermGoal = { type: 'wander', waypoint: { x: 1500, y: 100 } };
      draft.poiSlice.pois.otherCaravan = other;
      draft.poiSlice.pois['0-0'].childPoiIds.push(other.id);
    });
    const instance = controller();
    instance.moveToPoi('fixtureCaravan');
    instance.confirmEntry();
    read();
    const contact = { ...instance.getSimulation().pois.fixtureCaravan.position };
    const target = { ...caravan().group?.longTermGoal };
    const time = state().world.currentTime;
    state().interactionSlice.actions.performAction('fixture:groupTalk');
    read();
    expect(state().world.currentTime).toBe(time + 60 * 60_000);
    const changes = vi.fn();
    const unsubscribe = useGameState.subscribe(changes);
    state().interactionSlice.actions.performAction('fixture:partWays');
    unsubscribe();
    expect(changes).toHaveBeenCalledTimes(1);
    expect(state().ui.currentScreen).toBe('regionMap');
    expect(caravan().regionPosition).toEqual(contact);
    expect(caravan().group?.longTermGoal).toEqual(target);
    expect((state().poiSlice.pois.otherCaravan as NonCellPoiNode).regionPosition?.x).toBeCloseTo(
      100 + 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * 60,
    );
    expect(state().world.regions['0-0']?.lastSimulatedTime).toBe(state().world.currentTime);
    expect(state().party).toMatchObject({ travelMode: 'normal', regionActivity: null });
    const reopened = controller();
    expect(reopened.hud.getState().paused).toBe(true);
    reopened.togglePause();
    reopened.advance(1);
    reopened.pause();
    expect(reopened.getSimulation().pois.fixtureCaravan.position.x).toBeCloseTo(contact.x + 23.04);
  });

  it('reopens inventory and overview at the same time without moving groups or consuming RNG', () => {
    const first = controller();
    first.togglePause();
    first.advance(1);
    first.navigate('characterDetails');
    const position = caravan().regionPosition;
    const target = caravan().group?.longTermGoal;
    configureGameRng({ mode: 'seeded', seed: 31 });
    state().ui.closeCharacterDetails();
    const next = controller();
    next.navigate('strategicMap');
    state().ui.closeStrategicMap();
    expect(caravan().regionPosition).toEqual(position);
    expect(caravan().group?.longTermGoal).toEqual(target);
    expect(gameRng()).toBe(createSeededRng(31)());
  });

  it('moves groups and accounts for time once when a camp rest crosses a time slot', () => {
    markFixturePoiForRemoval('fixtureAggressiveGroup');
    markFixturePoiForRemoval('fixturePatrol');
    update((draft) => {
      draft.world.currentTime = new Date('2069-05-10T11:59:00').getTime();
    });
    const instance = controller();
    const before = instance.getSimulation().pois.fixtureCaravan.position;
    const time = state().world.currentTime;
    instance.makeCamp();
    instance.rest(60);
    instance.advance(2);
    expect(instance.hud.getState()).toMatchObject({ paused: true, camp: { type: 'idle' } });
    expect(instance.getSimulation().currentTime).toBe(time + 60 * 60_000);
    expect(state().world.currentTime).toBe(time + 60_000);
    expect(caravan().regionPosition).not.toEqual(before);
    expect(state().world.regions['0-0']?.lastSimulatedTime).toBe(state().world.currentTime);
  });

  it('keeps the selected group until it reaches the nearest exit after midnight', () => {
    setFixtureRegionTime(new Date('2069-05-10T23:59:54').getTime());
    update((draft) => {
      const poi = draft.poiSlice.pois.fixtureCaravan as NonCellPoiNode;
      poi.details.lifetimeDaysLeft = 1;
      poi.regionPosition = { x: VALLEY_EAST_GATE.x - 20, y: VALLEY_EAST_GATE.y };
      // fixtureCaravan — мобильная группа. В этом сценарии она стоит до полуночи.
      poi.group!.longTermGoal = { type: 'stationary' };
    });
    const instance = controller();
    instance.moveToPoi('fixtureCaravan');
    instance.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
    expect(caravan()).toMatchObject({
      details: { lifetimeDaysLeft: null },
      group: {
        longTermGoal: {
          type: 'route',
          stops: [],
          finish: { type: 'point', position: VALLEY_EAST_GATE },
        },
      },
    });
    expect(caravan().pendingRemoval).toBeUndefined();
    expect(instance.hud.getState()).toMatchObject({
      paused: false,
      target: { poiId: 'fixtureCaravan' },
    });
    instance.advance(3 / GAME_MINUTES_PER_REAL_SECOND);
    expect(instance.hud.getState()).toMatchObject({ paused: true, targetLost: true, target: null });
    expect(instance.getSimulation().departedPoiIds).toEqual(['fixtureCaravan']);
    expect(instance.getSimulation().pois.fixtureCaravan).toBeUndefined();
    instance.navigate('strategicMap');
    expect(state().poiSlice.pois.fixtureCaravan).toBeUndefined();
  });
});
