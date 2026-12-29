import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_DEFINITIONS } from '@/data/initial/actions';
import { createInitialDataBundle } from '@/data/initial/bundle';
import { FRAME_DEFINITIONS } from '@/data/initial/frames';
import { INTERCEPTOR_DEFINITIONS } from '@/data/initial/interceptors';
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import * as regions from '@/data/initial/regions';
import { useGameState } from '@/state/useGameState';
import { calculateAttackResult } from '@/systems/combat/combatHelpers';
import type { AttackForecast } from '@/systems/combat/combatHelpers';
import { configureGameRng, createSeededRng, gameRng, randomInt } from '@/systems/rolls/rng';
import { TravelManager } from '@/systems/travel/travelManager';
import { validateInitialData } from '@/systems/validation/validateInitialData';
import { resolvePoiEntryBlock } from '@/systems/world/poiEntry';
import { enterFixtureHub, markFixturePoiForRemoval } from '@/systems/world/testRegionEntry';
import type { ActionDefinition } from '@/types/action.types';
import { isNonCellNode } from '@/types/worldNode.types';
import { getNextTimeOfDayStart } from '@/utils/timeOfDay';

import { resolveInteractionPresentation } from './presentation';
import { performTestFrameAction } from './testFrameAction';

const state = () => useGameState.getState();
const read = () => state().interactionSlice.actions.continueInteraction();
const actionId = 'timingTest:action';
const arrivalFrame = 'fixtureHub:timingTest';
const sourceEvent = 'timingTest:source';
const arrivalEvent = 'timingTest:arrival';
const hubTemplate = POI_TEMPLATES.fixtureHub;
const yardTemplate = POI_TEMPLATES.fixtureOpenSite;
const install = (action: ActionDefinition) => {
  ACTION_DEFINITIONS[actionId] = action;
};
const act = () => performTestFrameAction(actionId);
const nearMidnight = () => {
  const now = new Date(state().world.currentTime);
  state().world.actions.changeTime(24 * 60 - now.getHours() * 60 - now.getMinutes() - 10);
  read();
};

beforeEach(() => {
  useGameState.setState(useGameState.getInitialState(), true);
  state().characters.actions.resetProtagonist();
  state().characters.actions.resetStaminaToMax('protagonist');
  state().world.actions.startNewGame();
  state().inventory.actions.modifyMoney('protagonist', 100);
  enterFixtureHub();
  read();
});

afterEach(() => {
  configureGameRng({ mode: 'random' });
  vi.restoreAllMocks();
  delete ACTION_DEFINITIONS[actionId];
  delete FRAME_DEFINITIONS[arrivalFrame];
  delete INTERCEPTOR_DEFINITIONS[sourceEvent];
  delete INTERCEPTOR_DEFINITIONS[arrivalEvent];
  POI_TEMPLATES.fixtureHub = hubTemplate;
  POI_TEMPLATES.fixtureOpenSite = yardTemplate;
});

describe('Transition duration and mandatory continuation', () => {
  it('keeps the source scene until continue, then spends four hours before opening a Frame', () => {
    FRAME_DEFINITIONS[arrivalFrame] = { background: 'arrival-background', narrative: ['Awake.'] };
    install({
      label: 'A fight',
      cost: { time: 5 },
      check: {
        type: 'chance',
        chance: 0,
        onSuccess: {},
        onFail: {
          narrative: ['Knocked out.'],
          transition: { type: 'frame', frameId: arrivalFrame, time: 240 },
        },
      },
    });
    const time = state().world.currentTime;
    const background = resolveInteractionPresentation(state()).background;
    const history = state().interactionSlice.currentInteraction?.log ?? [];
    act();
    expect(state().world.currentTime).toBe(time + 5 * 60000);
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe('fixtureHub');
    expect(resolveInteractionPresentation(state()).background).toBe(background);
    expect(state().interactionSlice.currentInteraction?.log).toEqual(history);
    expect(state().interactionSlice.currentInteraction?.currentEntry?.blocks).toEqual([
      'Knocked out.',
    ]);
    read();
    expect(state().world.currentTime).toBe(time + 245 * 60000);
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe(arrivalFrame);
    expect(resolveInteractionPresentation(state())).toMatchObject({
      background: 'arrival-background',
      reading: { mode: 'narrative', blocks: ['Awake.'] },
    });
    expect(state().interactionSlice.currentInteraction?.log).toEqual([
      ...history,
      { blocks: ['Knocked out.'] },
    ]);
    read();
    read();
    expect(state().world.currentTime).toBe(time + 245 * 60000);
    expect(state().interactionSlice.currentInteraction?.currentEntry).toBeNull();
    expect(state().interactionSlice.currentInteraction?.log).toEqual([
      ...history,
      { blocks: ['Knocked out.'] },
      { blocks: ['Awake.'] },
    ]);
  });

  it('preserves a pending transition through inventory and blocks time and travel commands', () => {
    install({
      label: 'Wait',
      result: {
        narrative: ['Leaving.'],
        transition: { type: 'poi', poiId: 'fixtureOpenSite', time: 240 },
      },
    });
    act();
    const pending = state().interactionSlice.pendingTransition;
    const interaction = state().interactionSlice.currentInteraction;
    const time = state().world.currentTime;
    state().world.actions.travelToPoi('0-0');
    state().world.actions.changeTime(60);
    state().world.actions.restForMinutes(60);
    state().ui.openCharacterDetails();
    state().ui.closeCharacterDetails();
    expect(state().interactionSlice.pendingTransition).toBe(pending);
    expect(state().interactionSlice.currentInteraction).toBe(interaction);
    expect(state().world.currentTime).toBe(time);
    expect(state().inventory.containers.protagonist.money).toBe(100);
    read();
    expect(state().world.currentTime).toBe(time + 240 * 60000);
    expect(state().party.currentPartyPosition).toBe('fixtureOpenSite');
  });

  it.each([false, true])(
    'throws and preserves the state before blocked travel (waits for Continue: %s)',
    (waitsForContinue) => {
      install({
        label: 'Leave',
        cost: { money: 7, time: 3 },
        result: {
          effects: [{ type: 'setPoiEntryDisabled', poiId: 'fixtureOpenSite', isDisabled: true }],
          narrative: waitsForContinue ? ['Leaving.'] : undefined,
          transition: { type: 'poi', poiId: 'fixtureOpenSite' },
        },
      });
      if (waitsForContinue) act();

      const beforeTravel = state();
      expect(waitsForContinue ? read : act).toThrow(
        'Cannot travel from fixtureHub to fixtureOpenSite',
      );
      expect(state()).toBe(beforeTravel);
    },
  );

  it.each([
    ['poi', 'travel'],
    ['relocateToPoi', 'relocate'],
  ] as const)(
    'keeps Continue blocked for %s when Action time takes the destination past closing',
    (type, operation) => {
      const poiId = 'fixtureClosedSite';
      const now = state().world.currentTime;
      const closingTime = getNextTimeOfDayStart(now, 'night');
      expect(TravelManager.computeTravel(state(), poiId).canTravel).toBe(true);
      install({
        label: 'Prepare to leave',
        cost: { money: 7, time: (closingTime - now) / 60000 },
        result: {
          narrative: ['Ready to leave.'],
          transition: { type, poiId },
        },
      });
      act();

      const beforeContinue = state();
      const error = `Cannot ${operation} from fixtureHub to ${poiId}`;
      expect(beforeContinue.world.currentTime).toBe(closingTime);
      expect(resolvePoiEntryBlock(beforeContinue, poiId)).toBe('closed');
      expect(beforeContinue.inventory.containers.protagonist.money).toBe(93);
      expect(read).toThrow(error);
      expect(state()).toBe(beforeContinue);

      state().world.actions.restUntilMorning();
      state().world.actions.travelToPoi('0-0');
      state().interactionSlice.actions.performAction('fixture:openInnerFrame');
      expect(read).toThrow(error);
      expect(state()).toBe(beforeContinue);
      expect(resolveInteractionPresentation(state()).reading).toMatchObject({
        mode: 'narrative',
        blocks: ['Ready to leave.'],
      });
    },
  );

  it.each([undefined, 0, 240])(
    'uses %s as a POI duration override, preserving default travel when absent',
    (duration) => {
      const { timeCost, staminaCost } = TravelManager.computeTravel(state(), 'fixtureOpenSite');
      const stamina = state().characters.byId.protagonist.stamina;
      install({
        label: 'Move',
        cost: { time: 3 },
        result: {
          narrative: ['Leaving.'],
          transition: { type: 'poi', poiId: 'fixtureOpenSite', time: duration },
        },
      });
      const time = state().world.currentTime;
      act();
      expect(state().world.currentTime).toBe(time + 3 * 60000);
      read();
      expect(state().world.currentTime).toBe(time + (3 + (duration ?? timeCost)) * 60000);
      expect(state().characters.byId.protagonist.stamina).toBe(stamina - staminaCost);
    },
  );

  it('executes a timed transition without an extra click when the Action has no narrative', () => {
    install({
      label: 'Move',
      cost: { time: 3 },
      result: {
        transition: { type: 'poi', poiId: 'fixtureOpenSite', time: 10 },
      },
    });
    const time = state().world.currentTime;
    act();
    expect(state().world.currentTime).toBe(time + 13 * 60000);
    expect(state().party.currentPartyPosition).toBe('fixtureOpenSite');
    expect(state().interactionSlice.pendingTransition).toBeNull();
  });

  it.each(['1-0', 'fixtureDecaySite'])(
    'rejects invalid authored relocation to %s before changing the scene',
    (poiId) => {
      install({ label: 'Teleport', result: { transition: { type: 'relocateToPoi', poiId } } });
      const before = state();
      expect(act).toThrow('without a region map for 1-0');
      expect(state()).toBe(before);
    },
  );

  it('applies a timed region entrance once after Continue, keeping the previous contact until then', () => {
    const gate = { x: 40, y: 380 };
    const maps = regions.REGION_MAP_DEFINITIONS;
    vi.spyOn(regions, 'REGION_MAP_DEFINITIONS', 'get').mockReturnValue({
      ...maps,
      '1-0': { size: { width: 1600, height: 1600 }, background: 'ruins.png', exits: [gate] },
    });
    const before = state();
    install({
      label: 'Leave the valley',
      result: {
        narrative: ['The road turns east.'],
        transition: { type: 'enterRegion', cellId: '1-0', entry: gate, time: 15 },
      },
    });
    act();
    expect(state().party.currentPartyPosition).toBe('fixtureHub');
    expect(state().party.regionPosition).toEqual(before.party.regionPosition);
    expect(state().world.regions['1-0']).toBeUndefined();
    read();
    expect(state().world.currentTime).toBe(before.world.currentTime + 15 * 60_000);
    expect(state().world.regions['1-0']?.lastSimulatedTime).toBe(state().world.currentTime);
    expect(state().party).toMatchObject({
      currentPartyPosition: '1-0',
      regionPosition: gate,
      regionActivity: null,
    });
    expect(state().interactionSlice.pendingTransition).toBeNull();
  });

  it('does not guess between entrances when a direct relocation omits its gate', () => {
    const maps = regions.REGION_MAP_DEFINITIONS;
    vi.spyOn(regions, 'REGION_MAP_DEFINITIONS', 'get').mockReturnValue({
      ...maps,
      '1-0': maps['0-0'],
    });
    install({ label: 'Teleport', result: { transition: { type: 'relocateToPoi', poiId: '1-0' } } });
    const before = state();
    expect(act).toThrow('requires enterRegion');
    expect(state()).toBe(before);
  });

  it.each([
    ['fixtureDecaySite', 'poiView'],
    ['1-0', 'regionMap'],
  ])('relocates instantly from the hub to %s without walking costs', (poiId, screen) => {
    const entry = { x: 30, y: 770 };
    const maps = regions.REGION_MAP_DEFINITIONS;
    vi.spyOn(regions, 'REGION_MAP_DEFINITIONS', 'get').mockReturnValue({
      ...maps,
      '1-0': {
        size: { width: 1600, height: 1600 },
        background: 'ruins.png',
        exits: [{ x: 800, y: 20 }, entry],
      },
    });
    useGameState.setState(
      produce(state(), (draft) => {
        const site = draft.poiSlice.pois.fixtureDecaySite;
        if (isNonCellNode(site)) site.regionPosition = { x: 400, y: 500 };
      }),
    );
    expect(TravelManager.computeTravel(state(), poiId).canTravel).toBe(false);
    install({
      label: 'Teleport',
      result: {
        transition:
          screen === 'regionMap'
            ? { type: 'enterRegion', cellId: poiId, entry }
            : { type: 'relocateToPoi', poiId },
      },
    });
    const before = state();
    act();
    expect(before.party.currentPartyPosition).toBe('fixtureHub');
    expect(state().party.currentPartyPosition).toBe(poiId);
    expect(state().world.currentTime).toBe(before.world.currentTime);
    expect(state().characters.byId.protagonist.stamina).toBe(
      before.characters.byId.protagonist.stamina,
    );
    expect(state().ui.currentScreen).toBe(screen);
    if (screen === 'poiView') {
      expect(state().interactionSlice.currentInteraction).toMatchObject({
        poiId,
        activeFrameId: poiId,
        log: [],
      });
      read();
      const midnight = getNextTimeOfDayStart(state().world.currentTime, 'late_night');
      state().world.actions.restUntilMorning();
      expect(state().world.regions['0-0']?.lastSimulatedTime).toBe(midnight);
      expect(state().world.regions['1-0']?.lastSimulatedTime).toBe(midnight);
      state().world.actions.travelToPoi('1-0');
      expect(state().world.regions['1-0']?.lastSimulatedTime).toBe(state().world.currentTime);
      expect(state().world.regions['0-0']?.lastSimulatedTime).toBe(midnight);
      expect(state().party.regionPosition).toEqual({ x: 400, y: 500 });
    } else {
      expect(state().interactionSlice.currentInteraction).toBeNull();
      expect(state().party.regionPosition).toEqual(entry);
      expect(state().party.regionPosition).not.toBe(entry);
      expect(state().party.regionActivity).toBeNull();
    }
    state().ui.goToScreen('strategicMap');
    state().ui.closeStrategicMap();
    expect(state().ui.currentScreen).toBe('regionMap');
  });

  it('waits for Continue before relocating to a sibling POI and resolves its schedule on arrival', () => {
    state().world.actions.travelToPoi('fixtureOpenSite');
    read();
    state().world.actions.changeTime(8 * 60);
    install({
      label: 'A fight',
      cost: { time: 5 },
      result: {
        narrative: ['Knocked out.'],
        transition: { type: 'relocateToPoi', poiId: 'fixtureClosedSite', time: 240 },
      },
    });
    const start = state().world.currentTime;
    act();
    expect(state().world.currentTime).toBe(start + 5 * 60000);
    expect(state().party.currentPartyPosition).toBe('fixtureOpenSite');
    read();
    expect(state().party.currentPartyPosition).toBe('fixtureClosedSite');
    expect(state().world.currentTime).toBe(start + 245 * 60000);
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe('system:poiClosed');
    expect(state().interactionSlice.pendingTransition).toBeNull();
  });

  it.each(['fixtureBlockedSite', 'fixtureTempSite'])(
    'reports a blocked or expired relocation destination %s and preserves Continue',
    (poiId) => {
      install({
        label: 'Wait for transport',
        cost: { time: 2 * 24 * 60 },
        result: {
          narrative: ['Time to leave.'],
          transition: { type: 'relocateToPoi', poiId },
        },
      });
      act();
      const beforeContinue = state();
      expect(read).toThrow(`Cannot relocate from fixtureHub to ${poiId}`);
      expect(state()).toBe(beforeContinue);
    },
  );

  it('continues the NPC scene when cost.time ends the NPC shift', () => {
    state().interactionSlice.actions.startNpcConversation('keeper', 'fixtureKeeper');
    read();
    install({
      label: 'Wait',
      cost: { time: 12 * 60 },
      result: {
        narrative: ['The shift has ended.'],
        transition: { type: 'frame', frameId: 'fixtureHub/keeper:inner' },
      },
    });
    act();
    read();
    expect(state().interactionSlice.currentInteraction?.npcId).toBe('fixtureKeeper');
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe(
      'fixtureHub/keeper:inner',
    );
    expect(state().interactionSlice.currentInteraction?.poiId).toBe('fixtureHub');
    expect(state().interactionSlice.pendingTransition).toBeNull();
  });

  it('crosses midnight with the source interaction closed and only executes destination entry events', () => {
    nearMidnight();
    INTERCEPTOR_DEFINITIONS[sourceEvent] = {
      result: { effects: [{ type: 'addMoney', amount: 100 }] },
    };
    INTERCEPTOR_DEFINITIONS[arrivalEvent] = {
      result: { effects: [{ type: 'addMoney', amount: 7 }] },
    };
    POI_TEMPLATES.fixtureHub = { ...hubTemplate, interceptorIds: [sourceEvent] };
    POI_TEMPLATES.fixtureOpenSite = { ...yardTemplate, interceptorIds: [arrivalEvent] };
    install({
      label: 'A fight',
      cost: { time: 5 },
      result: {
        narrative: ['Knocked out.'],
        transition: { type: 'poi', poiId: 'fixtureOpenSite', time: 240 },
      },
    });
    const time = state().world.currentTime;
    act();
    read();
    expect(state().world.currentTime).toBe(time + 245 * 60000);
    expect(state().party.currentPartyPosition).toBe('fixtureOpenSite');
    expect(state().inventory.containers.protagonist.money).toBe(107);
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe('fixtureOpenSite');
  });

  it('applies region effects in Action order using the current POI and inclusive thresholds', () => {
    const effect = {
      type: 'changeRegionParameter',
      cellParam: 'contamination',
      delta: 10,
      max: 80,
    } as const;
    install({ label: 'Pollute the valley', result: { effects: [effect, effect] } });
    act();
    expect(state().poiSlice.pois['0-0']).toMatchObject({
      details: { regionParameters: { contamination: 90 } },
    });
  });

  it('uses the configured seed across an Action, a day boundary, arrival and a combat roll', () => {
    state().world.actions.travelToPoi('fixtureOpenSite');
    read();
    // Изолируем броски сцены и загрязнения от отправки стай и боёв NPC.
    markFixturePoiForRemoval('fixtureDogDen');
    for (const poi of Object.values(state().poiSlice.pois)) {
      if (isNonCellNode(poi) && poi.group) markFixturePoiForRemoval(poi.id);
    }
    const before = state();
    const morning = getNextTimeOfDayStart(before.world.currentTime, 'morning');
    const minutes = (morning - before.world.currentTime) / 60000;
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.99);

    INTERCEPTOR_DEFINITIONS[arrivalEvent] = {
      appearanceChance: 0.5,
      check: {
        type: 'chance',
        chance: 0.6,
        onSuccess: { effects: [{ type: 'addMoney', amount: 7 }] },
        onFail: {},
      },
    };
    POI_TEMPLATES.fixtureHub = { ...hubTemplate, interceptorIds: [arrivalEvent] };
    install({
      label: 'Return to the hub',
      check: {
        type: 'chance',
        chance: 0.5,
        onSuccess: {
          effects: [{ type: 'changeRegionParameter', cellParam: 'threat', delta: 1, chance: 0.5 }],
          narrative: ['Ready to leave.'],
          transition: { type: 'parentPoi', time: minutes },
        },
        onFail: {},
      },
    });

    const travelWithSeed = () => {
      configureGameRng({ mode: 'seeded', seed: 72 });
      act();
      read();
    };

    const attack: AttackForecast = {
      attackerId: 'protagonist',
      targetId: 'enemy',
      minDamage: 10,
      maxDamage: 20,
      armorPiercing: 0,
      attackPerTurn: 1,
      weaponType: 'meleeWeapon',
      lethality: 0,
      hitChancePercent: 50,
      critChancePercent: 50,
      targetDefense: 0,
      delayPoints: 0,
      relativeDelay: 0,
      canKill: false,
      averageDamage: 15,
      effectiveDamage: 7.5,
    };

    travelWithSeed();
    const arrived = state();
    expect(arrived.world.currentTime).toBe(morning);
    expect(arrived.party.currentPartyPosition).toBe('fixtureHub');
    expect(arrived.poiSlice.pois['0-0']).toMatchObject({
      details: { regionParameters: { threat: 151 } },
    });
    expect(arrived.poiSlice.pois['1-0']).toMatchObject({
      details: { regionParameters: { contamination: 521 } },
    });
    expect(arrived.occupancySlice.slotOccupants.fixtureHub?.visitor).toBe('fixtureStranger');
    expect(arrived.inventory.containers.protagonist.money).toBe(107);
    const combatResult = calculateAttackResult(attack);
    expect(combatResult[0]).toMatchObject({ type: 'hit', damage: 10 });

    useGameState.setState(before, true);
    travelWithSeed();
    expect(state()).toEqual(arrived);
    expect(calculateAttackResult(attack)).toEqual(combatResult);
    expect(random).not.toHaveBeenCalled();

    configureGameRng({ mode: 'random' });
    randomInt(0, 10);
    expect(random).toHaveBeenCalledTimes(1);
  });

  it('restarts the configured sequence when starting a new game', () => {
    configureGameRng({ mode: 'seeded', seed: 72 });
    const expected = createSeededRng(72);
    expect(gameRng()).toBe(expected());
    expect(gameRng()).toBe(expected());

    state().world.actions.startNewGame();
    const firstAfterBootstrap = gameRng();

    state().world.actions.startNewGame();
    expect(gameRng()).toBe(firstAfterBootstrap);
  });

  it('protects the destination during timed travel and arrives at its mandatory exit', () => {
    nearMidnight();
    useGameState.setState(
      produce(state(), (draft) => {
        const poi = draft.poiSlice.pois.fixtureTempSite;
        if (isNonCellNode(poi)) poi.details.lifetimeDaysLeft = 1;
      }),
    );
    install({
      label: 'Move',
      result: {
        narrative: ['Leaving.'],
        transition: { type: 'poi', poiId: 'fixtureTempSite', time: 1440 + 240 },
      },
    });
    const time = state().world.currentTime;
    act();
    read();
    expect(state().world.currentTime).toBe(time + (1440 + 240) * 60000);
    expect(state().poiSlice.pois.fixtureTempSite).toMatchObject({ pendingRemoval: true });
    expect(state().party.currentPartyPosition).toBe('fixtureTempSite');
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe(
      'system:poiPendingRemoval',
    );
    expect(state().interactionSlice.pendingTransition).toBeNull();
  });

  it('keeps the source and its result through cleanup until the pending parent transition', () => {
    state().world.actions.travelToPoi('fixtureTempSite');
    read();
    nearMidnight();
    install({
      label: 'Move',
      cost: { time: 20 },
      result: {
        narrative: ['Leaving.'],
        effects: [{ type: 'markCurrentPoiForRemoval' }],
        transition: { type: 'parentPoi', time: 240 },
      },
    });
    const time = state().world.currentTime;
    act();
    expect(state().world.currentTime).toBe(time + 20 * 60000);
    expect(state().party.currentPartyPosition).toBe('fixtureTempSite');
    expect(state().poiSlice.pois.fixtureTempSite).toMatchObject({ pendingRemoval: true });
    expect(state().interactionSlice.pendingTransition?.type).toBe('parentPoi');
    expect(state().interactionSlice.currentInteraction?.currentEntry?.blocks).toEqual(['Leaving.']);
    read();
    expect(state().world.currentTime).toBe(time + 260 * 60000);
    expect(state().party.currentPartyPosition).toBe('fixtureHub');
    expect(state().interactionSlice.pendingTransition).toBeNull();
    expect(state().interactionSlice.currentInteraction?.log).toEqual([]);
    expect(state().poiSlice.pois.fixtureTempSite).toMatchObject({ pendingRemoval: true });
  });

  it.each([-1, NaN, Infinity])(
    'rejects invalid transition duration %s in authored data',
    (duration) => {
      const bundle = createInitialDataBundle();
      const issues = validateInitialData({
        ...bundle,
        actions: {
          ...bundle.actions,
          [actionId]: {
            label: 'Invalid',
            result: { transition: { type: 'root', time: duration } },
          },
        },
      });
      expect(issues.some((issue) => issue.path.endsWith('transition.time'))).toBe(true);
    },
  );
});
