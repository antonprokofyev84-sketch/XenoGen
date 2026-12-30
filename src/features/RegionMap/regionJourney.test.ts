import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_DEFINITIONS } from '@/data/initial/actions';
import { LANDMARK_PLACEMENTS } from '@/data/initial/fixtures/regionLandmarks.fixture';
import { VALLEY_SOUTH_GATE } from '@/data/initial/fixtures/regions.fixture';
import { REGION_POI_CONTACT_DISTANCE } from '@/data/region.rules';
import { INNER_SCENE_MOVE } from '@/data/travel.rules';
import { questDraft } from '@/state/gameSlices/quest';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { useMapInteractionStore } from '@/state/useMapInteractionStore';
import { performTestFrameAction } from '@/systems/interaction/testFrameAction';
import * as groupProfiles from '@/systems/region/groupProfile';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { regionDistance } from '@/systems/region/movement';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { testObservation } from '@/systems/region/testGroup';
import { configureGameRng } from '@/systems/rolls/rng';
import { TravelManager } from '@/systems/travel/travelManager';
import { canEnterPoi, resolvePoiEntryBlock } from '@/systems/world/poiEntry';
import { enterFixtureHub, markFixturePoiForRemoval } from '@/systems/world/testRegionEntry';
import type { ActionTransition } from '@/types/action.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';

import { RegionController } from './RegionController';
import { synchronizeRegion } from './regionWorld';
import { placeStationaryGuards } from './testRegionGuards';

const state = () => useGameState.getState();
const update = (operation: (draft: StoreState) => void) =>
  useGameState.setState(produce(state(), operation));
const controller = () => new RegionController(createRegionSimulation(state()), synchronizeRegion);
const read = () => {
  while (state().interactionSlice.currentInteraction?.currentEntry) {
    state().interactionSlice.actions.continueInteraction();
  }
};
const arriveAt = (poiId: string) => {
  const instance = controller();
  instance.moveToPoi(poiId);
  instance.advance(100);
  expect(instance.hud.getState()).toMatchObject({ paused: true, arrivedPoiId: poiId });
  return instance;
};
const enterHub = () => {
  const instance = arriveAt('fixtureHub');
  instance.confirmEntry();
  read();
  return instance;
};
const actionId = 'regionJourney:transition';

beforeEach(() => {
  configureGameRng({ mode: 'seeded', seed: 812 });
  useGameState.setState(useGameState.getInitialState(), true);
  useMapInteractionStore.getState().actions.reset();
  state().characters.actions.resetProtagonist();
  state().characters.actions.resetStaminaToMax('protagonist');
  state().world.actions.startNewGame();
  update(placeStationaryGuards);
});

afterEach(() => {
  configureGameRng({ mode: 'random' });
  delete ACTION_DEFINITIONS[actionId];
});

describe('The first regional journey', () => {
  it.each(LANDMARK_PLACEMENTS)(
    'enters $id and returns to the same point on the map',
    ({ id, regionPosition }) => {
      update((draft) => {
        // Bootstrap создаёт стартовый регион, все ориентиры размещены на его карте.
        draft.party.regionPosition = { ...regionPosition! };
      });
      arriveAt(id).confirmEntry();
      read();
      expect(state().party.currentPartyPosition).toBe(id);
      state().interactionSlice.actions.performAction('fixture:leaveSite');
      read();
      expect(state().ui.currentScreen).toBe('regionMap');
      expect(controller().getSimulation().partyPosition).toEqual(regionPosition);
    },
  );

  it('carries NPC losses and two battlefields through a patrol interception, trade and a second ambush in camp', ({
    onTestFinished,
  }) => {
    // В обоих боях остаются места сражений, а патруль при встрече выбирает агрессию.
    configureGameRng({ mode: 'seeded', seed: 193 });
    const hero = state().characters.protagonistId;
    state().characters.actions.setMainStat(hero, 'per', 50);
    state().characters.actions.setSkill(hero, 'scouting', 50);
    // Для двух боёв на одном маршруте часовые должны видеть даже разведчика со скрытностью 100.
    const resolve = groupProfiles.resolveGroupProfile;
    const sentries = vi
      .spyOn(groupProfiles, 'resolveGroupProfile')
      .mockImplementation((state, poi) => {
        const profile = resolve(state, poi);
        if (poi.id === 'fixtureAggressiveGroup' || poi.id === 'fixtureCowardlyGroup')
          profile.scout = { perception: 340, scouting: 340 };
        return profile;
      });
    onTestFinished(() => sentries.mockRestore());
    // На этом маршруте патруль охраняет таверну на своём стартовом посту.
    update((draft) => {
      const patrol = draft.poiSlice.pois.fixturePatrol as NonCellPoiNode;
      // Патруль создан из мобильного шаблона.
      patrol.group!.longTermGoal = { type: 'stationary' };
    });
    arriveAt('fixtureCaravan').confirmEntry();
    read();
    expect(state().party.currentPartyPosition).toBe('fixtureCaravan');
    const arrival = state().world.currentTime;
    state().interactionSlice.actions.performAction('fixture:groupTalk');
    read();
    expect(state().world.currentTime).toBe(arrival + 3_600_000);
    state().interactionSlice.actions.performAction('fixture:partWays');
    read();
    expect(state().ui.currentScreen).toBe('regionMap');

    const trip = controller();
    expect(state().poiSlice.pois.fixtureCaravan).toBeDefined();
    expect(state().poiSlice.pois.fixtureStealthGroup).toBeDefined();
    trip.moveToPoi('fixtureHub');
    trip.advance(100);
    read();
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe('fixturePatrol:attack');
    expect(state().party.regionActivity).toBeNull();
    for (const id of ['fixtureCaravan', 'fixtureStealthGroup']) {
      expect(trip.getSimulation().defeatedPoiIds).toContain(id);
      expect(state().poiSlice.pois[id]).toBeUndefined();
    }
    const sites = ['dynamic:0-0:1', 'dynamic:0-0:2'];
    expect(trip.getSimulation().defeatedPoiIds).toHaveLength(2);
    for (const id of sites) {
      expect(state().poiSlice.pois[id]).toMatchObject({
        templateId: 'battlefield',
        regionPosition: trip.getSimulation().pois[id].position,
        details: { lifetimeDaysLeft: 2 },
      });
    }

    state().interactionSlice.actions.performAction('fixture:groupReprieve');
    read();
    const patrol = state().poiSlice.pois.fixturePatrol as NonCellPoiNode;
    // У мобильного патруля из bootstrap есть память об игроке, которого он перехватил.
    const record = patrol.group!.awareness.observations.$player;
    // Только что выполненная передышка задала срок запрета повторной атаки.
    const ignoreUntil = record.ignoreUntil!;
    enterHub();
    state().interactionSlice.actions.performAction('fixture:openTrade');
    expect(state().interactionSlice.isTrading).toBe(true);
    state().interactionSlice.actions.closeTrade();
    state().world.actions.travelToPoi('0-0');
    const camp = controller();
    camp.makeCamp();
    camp.sleep();
    camp.advance(30);
    read();
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe('fixturePatrol:attack');
    expect(state().world.currentTime).toBeGreaterThanOrEqual(ignoreUntil);
    expect(state().party.regionActivity).toBeNull();
    expect(state().world.regions['0-0']?.nextDynamicPoiSequence).toBe(3);
    expect(state().poiSlice.pois['0-0'].childPoiIds).toEqual(expect.arrayContaining(sites));
  });

  it('sleeps through the day tick once and reopens the idle camp at wake-up time', () => {
    // Изолируем смену дня от возможных перехватов во время сна.
    for (const id of ['fixtureAggressiveGroup', 'fixturePatrol']) markFixturePoiForRemoval(id);
    const camp = controller();
    const wakeUp = new Date('2069-05-11T07:00:00').getTime();
    expect(state().poiSlice.pois.fixtureTempSite.details).toMatchObject({ lifetimeDaysLeft: 2 });
    camp.makeCamp();
    camp.sleep();
    camp.advance(30);
    expect(camp.hud.getState()).toMatchObject({
      currentTime: wakeUp,
      paused: true,
      camp: { type: 'idle' },
    });
    // Автопауза оставляет в мире последнюю границу слота до ухода с карты.
    expect(state().world.currentTime).toBe(new Date('2069-05-11T04:00:00').getTime());
    camp.navigate('strategicMap');
    expect(state().world.currentTime).toBe(wakeUp);
    state().ui.closeStrategicMap();
    expect(controller().hud.getState()).toMatchObject({
      currentTime: wakeUp,
      paused: true,
      camp: { type: 'idle' },
    });
    expect(state().poiSlice.pois.fixtureTempSite.details).toMatchObject({ lifetimeDaysLeft: 1 });
  });

  it('ends evasion only after the last threat actually leaves during catch-up', () => {
    for (const id of ['fixtureCaravan', 'fixturePatrol', 'fixtureStealthGroup'])
      markFixturePoiForRemoval(id);
    update((draft) => {
      draft.world.currentTime = new Date('2069-05-10T23:59:54').getTime();
      // Bootstrap creates the starting map and both mobile fixtures.
      draft.world.regions['0-0']!.lastSimulatedTime = draft.world.currentTime;
      const runner = draft.poiSlice.pois.fixtureCowardlyGroup as NonCellPoiNode;
      const hunter = draft.poiSlice.pois.fixtureAggressiveGroup as NonCellPoiNode;
      hunter.details.lifetimeDaysLeft = 1;
      hunter.regionPosition = { x: VALLEY_SOUTH_GATE.x, y: VALLEY_SOUTH_GATE.y - 30 };
      // Преследователь не видит беглеца и может идти прямо к выходу.
      runner.regionPosition = { x: VALLEY_SOUTH_GATE.x, y: VALLEY_SOUTH_GATE.y - 300 };
      // Mobile placements have awareness and a map position.
      const awareness = runner.group!.awareness;
      awareness.observations[hunter.id] = testObservation(
        hunter.regionPosition,
        scriptedDecision('cowardly'),
        { time: draft.world.currentTime, priorityScore: 0.5 },
      );
      awareness.maneuver = { type: 'flee', task: 'evade' };
    });
    enterFixtureHub();
    read();
    state().world.actions.changeTime(0.1);
    const departing = state().poiSlice.pois.fixtureAggressiveGroup as NonCellPoiNode;
    expect(departing.group?.longTermGoal).toEqual({
      type: 'route',
      stops: [],
      finish: { type: 'point', position: VALLEY_SOUTH_GATE },
    });
    const runner = state().poiSlice.pois.fixtureCowardlyGroup as NonCellPoiNode;
    expect(runner.group?.awareness.maneuver.type).toBe('flee');
    state().world.actions.changeTime(20);
    state().world.actions.travelToPoi('0-0');
    const sim = createRegionSimulation(state());
    expect(sim.pois.fixtureAggressiveGroup).toBeUndefined();
    expect(
      sim.pois.fixtureCowardlyGroup.group?.awareness.observations.fixtureAggressiveGroup,
    ).toBeUndefined();
    expect(sim.pois.fixtureCowardlyGroup.group?.awareness.maneuver.type).toBe('ordinary');
  });

  it('sends the group in the current encounter to the nearest exit without ending the conversation', () => {
    const id = 'fixtureAggressiveGroup';
    const contact = { x: 900, y: 900 }; // Оба выхода равноудалены, южный идёт первым.
    update((draft) => {
      const target = draft.poiSlice.pois[id] as NonCellPoiNode;
      target.regionPosition = contact;
      target.details.lifetimeDaysLeft = 2;
      target.details.discoveryState = 'revealed';
      draft.party.regionPosition = contact;
    });
    const instance = controller();
    instance.moveToPoi(id);
    instance.confirmEntry();
    read();
    ACTION_DEFINITIONS[actionId] = {
      label: 'Send away',
      result: { effects: [{ type: 'leaveRegion' }] },
    };
    performTestFrameAction(actionId);
    read();
    expect(state().interactionSlice.currentInteraction?.poiId).toBe(id);
    expect(state().poiSlice.pois[id]).toMatchObject({
      details: { lifetimeDaysLeft: null },
      group: {
        longTermGoal: {
          type: 'route',
          stops: [],
          finish: { type: 'point', position: VALLEY_SOUTH_GATE },
        },
      },
    });
    state().world.actions.changeTime(30);
    ACTION_DEFINITIONS[actionId] = {
      label: 'Leave',
      result: { transition: { type: 'parentPoi', time: 0 } },
    };
    performTestFrameAction(actionId);
    expect(state().ui.currentScreen).toBe('regionMap');
    expect(createRegionSimulation(state()).pois[id].position).toEqual(contact);
  });

  it('returns to the original contact when the relocation target has entered battle', () => {
    configureGameRng({ mode: 'seeded', seed: 8 });
    state().world.actions.startNewGame();
    enterFixtureHub();
    read();
    const position = state().party.regionPosition;
    state().world.actions.changeTime(60);
    const before = state().world.currentTime;
    const poiId = 'fixtureCowardlyGroup';
    ACTION_DEFINITIONS[actionId] = {
      label: 'Move',
      result: { transition: { type: 'relocateToPoi', poiId, time: 1 } },
    };
    performTestFrameAction(actionId);
    read();
    const region = state().world.regions['0-0'];
    expect(
      region?.activeBattles.flatMap((battle) => battle.sides.flat().map(({ poiId }) => poiId)),
    ).toContain(poiId);
    expect(state().ui.currentScreen).toBe('regionMap');
    expect(state().party.currentPartyPosition).toBe('0-0');
    expect(state().party.regionPosition).toEqual(position);
    expect(state().interactionSlice.currentInteraction).toBeNull();
    expect(state().world.currentTime).toBe(before + 60_000);
  });

  it('stores the new contact before speaking after an authored relocation', () => {
    enterFixtureHub();
    read();
    const id = 'fixtureAggressiveGroup';
    ACTION_DEFINITIONS[actionId] = {
      label: 'Move',
      result: { transition: { type: 'relocateToPoi', poiId: id } },
    };
    performTestFrameAction(actionId);
    read();
    state().interactionSlice.actions.performAction('fixture:groupSpeak');
    read();
    const hunter = state().poiSlice.pois[id] as NonCellPoiNode;
    expect(hunter.group?.awareness.observations.$player.lastKnownPosition).toEqual(
      hunter.regionPosition,
    );
    state().interactionSlice.actions.performAction('fixture:partWays');
    expect(state().party.regionPosition).toEqual(hunter.regionPosition);
  });

  it('disallows entering a remote region child via the navigation command', () => {
    const before = state();
    expect(TravelManager.computeTravel(before, 'fixtureHub').canTravel).toBe(false);
    before.world.actions.travelToPoi('fixtureHub');
    expect(state()).toBe(before);
  });
  it('starts on the region and enters after one atomic confirmation, returning through the yard for free', () => {
    expect(state().ui.currentScreen).toBe('regionMap');
    const time = state().world.currentTime;
    const stamina = state().characters.byId.protagonist.stamina;
    const instance = arriveAt('fixtureHub');
    const arrivalTime = Math.round(instance.getSimulation().currentTime);
    const contact = { ...instance.getSimulation().partyPosition };
    expect(state().characters.byId.protagonist.stamina).toBe(stamina);
    expect(arrivalTime).toBeGreaterThan(time);
    expect(instance.getSimulation().members[0].stamina).toBe(stamina);
    const changes = vi.fn();
    const unsubscribe = useGameState.subscribe(changes);
    instance.confirmEntry();
    unsubscribe();
    expect(changes).toHaveBeenCalledTimes(1);
    expect(state().party.currentPartyPosition).toBe('fixtureHub');
    expect(state().ui.currentScreen).toBe('poiView');
    expect(state().world.currentTime).toBe(arrivalTime);
    expect(state().party.regionActivity).toBeNull();
    expect(state().occupancySlice.resolvedPoiIds.fixtureHub).toBe(true);
    read();

    expect(state().characters.byId.protagonist.stamina).toBe(stamina);
    state().world.actions.travelToPoi('fixtureOpenSite');
    read();
    state().world.actions.travelToPoi('fixtureHub');
    read();
    expect(state().world.currentTime).toBe(arrivalTime + 2 * INNER_SCENE_MOVE.timeCost * 60_000);
    expect(state().characters.byId.protagonist.stamina).toBeCloseTo(
      stamina - 2 * INNER_SCENE_MOVE.staminaCost,
    );
    const beforeExit = state();
    state().world.actions.travelToPoi('0-0');
    expect(state().world.currentTime).toBe(beforeExit.world.currentTime);
    expect(state().characters.byId.protagonist.stamina).toBe(
      beforeExit.characters.byId.protagonist.stamina,
    );
    expect(state().ui.currentScreen).toBe('regionMap');
    expect(state().interactionSlice.currentInteraction).toBeNull();
    expect(state().party).toMatchObject({ regionPosition: contact, regionActivity: null });
    expect(state().poiSlice.pois['0-0'].details).not.toHaveProperty('explorationLevel');
    const reopened = controller();
    expect(reopened.hud.getState()).toMatchObject({ paused: true, target: null });
    const position = { ...reopened.getSimulation().partyPosition };
    reopened.setSpeed(1);
    reopened.advance(5);
    expect(reopened.getSimulation().partyPosition).toEqual(position);
  });

  it('declines an offer and offers the same nearby POI again without advancing time', () => {
    const instance = arriveAt('fixtureHub');
    const time = state().world.currentTime;
    const position = { ...instance.getSimulation().partyPosition };
    instance.declineEntry();
    expect(instance.hud.getState()).toMatchObject({ paused: true, arrivedPoiId: null });
    instance.moveToPoi('fixtureHub');
    expect(instance.hud.getState()).toMatchObject({ paused: true, arrivedPoiId: 'fixtureHub' });
    expect(instance.getSimulation().partyPosition).toEqual(position);
    expect(state().world.currentTime).toBe(time);
    instance.confirmEntry();
    expect(state().party.currentPartyPosition).toBe('fixtureHub');
  });

  it.each(['opens', 'closes'] as const)(
    'uses the arrival schedule when the POI %s during approach',
    (change) => {
      update((draft) => {
        draft.world.currentTime = new Date(
          change === 'opens' ? '2069-05-10T07:59:00' : '2069-05-10T19:59:00',
        ).getTime();
        // Bootstrap создал карту стартового региона; тест задаёт позицию в 100 единицах от входа.
        draft.party.regionPosition = { x: 1036, y: 1104 };
        const hub = draft.poiSlice.pois.fixtureHub as NonCellPoiNode;
        // Расписание fixtureHub полностью задано template.
        hub.schedule!.early_morning = 'closed';
        // То же полное расписание применяется и к вечерней границе.
        hub.schedule!.night = 'closed';
      });
      const instance = arriveAt('fixtureHub');
      const arrived = state();
      expect(canEnterPoi(arrived, 'fixtureHub')).toBe(change === 'opens');
      instance.confirmEntry();
      const time =
        change === 'opens'
          ? Math.round(instance.getSimulation().currentTime)
          : arrived.world.currentTime;
      expect(state().world.currentTime).toBe(time);
      if (change === 'opens') {
        expect(state().party.currentPartyPosition).toBe('fixtureHub');
      } else {
        expect(state().party.currentPartyPosition).toBe('0-0');
        expect(resolvePoiEntryBlock(state(), 'fixtureHub')).toBe('closed');
        expect(instance.hud.getState()).toMatchObject({ paused: true, arrivedPoiId: 'fixtureHub' });
      }
    },
  );

  it.each(['parentPoi', 'poi', 'relocateToPoi'] as const)(
    'returns through an authored %s transition at the saved contact, preserving explicit time',
    (type) => {
      const instance = enterHub();
      const contact = { ...instance.getSimulation().partyPosition };
      const before = state();
      let transition: ActionTransition;
      if (type === 'parentPoi') transition = { type, time: 6 };
      else transition = { type, poiId: '0-0', time: 6 };
      ACTION_DEFINITIONS[actionId] = { label: 'Return', result: { transition } };
      performTestFrameAction(actionId);
      expect(state().ui.currentScreen).toBe('regionMap');
      expect(state().world.currentTime).toBe(before.world.currentTime + 6 * 60_000);
      expect(state().characters.byId.protagonist.stamina).toBe(
        before.characters.byId.protagonist.stamina,
      );
      expect(state().party).toMatchObject({ regionPosition: contact, regionActivity: null });
      expect(state().poiSlice.pois['0-0'].details).not.toHaveProperty('explorationLevel');
    },
  );

  it('preserves the contact through several days, quest progression and trade inside the POI', () => {
    const instance = enterHub();
    const contact = { ...instance.getSimulation().partyPosition };
    update((draft) => questDraft.setQuestStage(draft, 'fixtureQuest', 'investigate'));
    read();
    state().world.actions.changeTime(3 * 24 * 60);
    read();
    expect(state().questSlice.questsById.fixtureQuest).toMatchObject({ stageId: 'report' });
    state().interactionSlice.actions.performAction('fixture:openTrade');
    expect(state().interactionSlice.isTrading).toBe(true);
    state().interactionSlice.actions.closeTrade();
    const before = state().world.currentTime;
    state().world.actions.travelToPoi('0-0');
    expect(state().world.currentTime).toBe(before);
    expect(state().party).toMatchObject({ regionPosition: contact, regionActivity: null });
    expect(state().ui.currentScreen).toBe('regionMap');
  });

  it('returns from a force exit with the contact and the entry ban intact', () => {
    const instance = enterHub();
    const contact = { ...instance.getSimulation().partyPosition };
    state().interactionSlice.actions.startNpcConversation('keeper', 'fixtureKeeper');
    read();
    performTestFrameAction('fixture:provokeVisitor');
    read();
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe(
      'fixtureHub/keeper:forceExit',
    );
    state().interactionSlice.actions.performAction('fixture:forcedLeaveWithBan');
    expect(state().ui.currentScreen).toBe('regionMap');
    expect(state().party.regionPosition).toEqual(contact);
    const next = controller();
    next.moveToPoi('fixtureHub');
    next.confirmEntry();
    expect(state().ui.currentScreen).toBe('regionMap');
    expect(resolvePoiEntryBlock(state(), 'fixtureHub')).toBe('entryRefused');
  });
});

describe('Overview and inventory navigation', () => {
  it('keeps the active route on pause through overview and inventory, and rejects travel between cells', () => {
    const instance = controller();
    instance.moveToPoint({ x: 1400, y: 1300 });
    instance.advance(2);
    instance.navigate('strategicMap');
    const position = state().party.regionPosition;
    const time = state().world.currentTime;
    const target = instance.hud.getState().target;
    expect(TravelManager.computeTravel(state(), '1-0').canTravel).toBe(false);
    state().world.actions.travelToPoi('1-0');
    expect(state().party.currentPartyPosition).toBe('0-0');
    useMapInteractionStore.getState().actions.setFocusedPoiId('0-0');
    state().ui.openCharacterDetails();
    state().ui.closeCharacterDetails();
    expect(state().ui.currentScreen).toBe('strategicMap');
    state().ui.closeStrategicMap();
    const next = controller();
    expect(state().ui.currentScreen).toBe('regionMap');
    expect(state().world.currentTime).toBe(time);
    expect(next.getSimulation().partyPosition).toEqual(position);
    expect(next.hud.getState()).toMatchObject({ target, paused: true });
  });

  it('returns from overview and inventory to the exact pending interaction inside the yard', () => {
    enterHub();
    state().world.actions.travelToPoi('fixtureOpenSite');
    read();
    ACTION_DEFINITIONS[actionId] = {
      label: 'Return',
      result: { narrative: ['Ready to leave.'], transition: { type: 'parentPoi' } },
    };
    performTestFrameAction(actionId);
    const before = state();
    state().ui.goToScreen('strategicMap');
    useMapInteractionStore.getState().actions.setFocusedPoiId('0-0');
    state().ui.openCharacterDetails();
    state().ui.closeCharacterDetails();
    state().ui.closeStrategicMap();
    expect(state().ui.currentScreen).toBe('poiView');
    expect(state().party).toEqual(before.party);
    expect(state().world).toEqual(before.world);
    expect(state().interactionSlice).toEqual(before.interactionSlice);
    read();
    expect(state().party.currentPartyPosition).toBe('fixtureHub');
    // Bootstrap и всё посещение сохраняют снимок стартовой клетки.
    expect(regionDistance(state().party.regionPosition, { x: 1136, y: 1104 })).toBeCloseTo(
      REGION_POI_CONTACT_DISTANCE,
    );
  });
});
