import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_DEFINITIONS } from '@/data/initial/actions';
import { createInitialDataBundle } from '@/data/initial/bundle';
import { interactionSelectors, useGameState } from '@/state/useGameState';
import { resolveCharacterSilhouette } from '@/systems/characters/characterImageFallback';
import { configureGameRng } from '@/systems/rolls/rng';
import { validateInitialData } from '@/systems/validation/validateInitialData';
import { enterFixtureHub, markFixturePoiForRemoval } from '@/systems/world/testRegionEntry';
import { advanceToNextDay } from '@/systems/world/testWorldTime';
import type { ActionDefinition } from '@/types/action.types';

import { resolveInteractionPresentation } from './presentation';
import { resolveInteractionOptions } from './resolveOptions';
import { performTestFrameAction } from './testFrameAction';

const state = () => useGameState.getState();
const read = () => state().interactionSlice.actions.continueInteraction();
const reading = () => resolveInteractionPresentation(state()).reading;
const count = (id: string) =>
  state()
    .inventory.containers.protagonist.items.filter((item) => item.templateId === id)
    .reduce((sum, item) => sum + item.quantity, 0);
const testId = 'readingTest:action';
const install = (action: ActionDefinition) => {
  ACTION_DEFINITIONS[testId] = action;
};
const act = () => performTestFrameAction(testId);

describe('Immediate Action costs and deferred transitions', () => {
  beforeEach(() => {
    useGameState.setState(useGameState.getInitialState(), true);
    state().characters.actions.resetProtagonist();
    state().characters.actions.resetStaminaToMax('protagonist');
    state().world.actions.startNewGame();
    state().inventory.actions.modifyMoney('protagonist', 100);
    state().inventory.actions.addItem('protagonist', {
      templateId: 'scrap',
      type: 'resource',
      rarity: 'common',
      quantity: 5,
    });
    enterFixtureHub();
  });
  afterEach(() => {
    delete ACTION_DEFINITIONS[testId];
    vi.restoreAllMocks();
  });

  it('presents entry text before the Actions mode', () => {
    const time = state().world.currentTime;
    expect(reading().mode).toBe('narrative');
    expect(state().inventory.containers.protagonist.money).toBe(100);
    expect(state().world.currentTime).toBe(time);
    read();
    expect(reading().mode).toBe('actions');
  });

  it('rejects choices while reading and checks the current NPC slot and Frame', () => {
    const before = state();
    const { actions } = before.interactionSlice;
    actions.performAction('fixture:openInnerFrame');
    actions.startNpcConversation('keeper', 'fixtureKeeper');
    before.world.actions.travelToPoi('fixtureOpenSite');
    expect(state()).toBe(before);

    read();
    const root = state();
    actions.startNpcConversation('keeper', 'fixtureVisitorA');
    actions.endNpcConversation();
    root.world.actions.travelToPoi('fixtureHiddenSite');
    expect(state()).toBe(root);

    actions.startNpcConversation('keeper', 'fixtureKeeper');
    expect(state().interactionSlice.currentInteraction?.npcId).toBe('fixtureKeeper');
    read();
    actions.performAction('fixture:openKeeperInner');
    read();
    const inner = state();
    actions.endNpcConversation();
    actions.startNpcConversation('keeper', 'fixtureKeeper');
    expect(state()).toBe(inner);
  });

  it('opens and closes trade through the interaction flow', () => {
    read();
    const before = state();
    const { actions } = before.interactionSlice;
    expect(actions.resolveTradeOffer(100, 10, 0)).toBe(false);
    expect(state()).toBe(before);

    actions.performAction('fixture:openTrade');
    expect(state().interactionSlice.isTrading).toBe(true);
    const trading = state();
    actions.performAction('fixture:openInnerFrame');
    expect(state()).toBe(trading);

    actions.closeTrade();
    expect(state().interactionSlice.isTrading).toBe(false);
  });

  it('keeps current text out of history and archives each portion exactly once on Continue', () => {
    const entry = state().interactionSlice.currentInteraction?.currentEntry;
    expect(entry?.blocks.length).toBeGreaterThan(0);
    expect(interactionSelectors.selectInteractionLog(state())).toEqual([]);
    read();
    expect(interactionSelectors.selectInteractionLog(state())).toEqual([entry]);
    expect(state().interactionSlice.currentInteraction?.currentEntry).toBeNull();
    read();
    expect(interactionSelectors.selectInteractionLog(state())).toEqual([entry]);

    install({ label: 'Test', result: { narrative: ['A new result.', { thought: 'A thought.' }] } });
    act();
    expect(interactionSelectors.selectInteractionLog(state())).toEqual([entry]);
    expect(state().interactionSlice.currentInteraction?.currentEntry?.blocks).toEqual([
      'A new result.',
      { thought: 'A thought.' },
    ]);
    read();
    expect(interactionSelectors.selectInteractionLog(state())).toEqual([
      entry,
      { blocks: ['A new result.', { thought: 'A thought.' }] },
    ]);
  });

  it.each([false, true])(
    'rejects an always Frame outside a conversation when opening it (deferred: %s)',
    (deferred) => {
      read();
      const frameId = 'fixtureHub/keeper:inner';
      install({
        label: 'Open the keeper scene',
        result: {
          narrative: deferred ? ['Opening the door.'] : undefined,
          transition: { type: 'frame', frameId },
        },
      });
      if (deferred) act();
      const before = state();

      expect(deferred ? read : act).toThrow(
        `npcDisplay: always requires an NPC context: ${frameId}`,
      );
      expect(state()).toBe(before);
    },
  );

  it.each([
    ['speaker', { speakerId: '$npc', text: 'Hello.' }, 'Narrative speaker $npc'],
    ['description', '{$npc} opens the door.', 'Narrative placeholder {$npc}'],
    ['thought', { thought: 'I should ask {$npc}.' }, 'Narrative placeholder {$npc}'],
    [
      'dialogue text',
      { speakerId: 'fixtureKeeper', text: 'Ask {$npc}.' },
      'Narrative placeholder {$npc}',
    ],
  ] as const)(
    'rejects an NPC reference in %s when recording narrative outside a conversation',
    (_, block, error) => {
      read();
      install({ label: 'Read the scene', result: { narrative: [block] } });
      const before = state();

      expect(act).toThrow(`${error} requires an NPC context`);
      expect(state()).toBe(before);
    },
  );

  it('keeps an explicitly named speaker in a POI scene', () => {
    read();
    const line = { speakerId: 'fixtureKeeper', text: 'Hello.' };
    install({ label: 'Read the scene', result: { narrative: [line] } });

    act();

    expect(reading()).toEqual({ mode: 'narrative', blocks: [line] });
  });

  it('combines the first-meeting Interceptor and root Frame into one current portion', () => {
    read();
    const poiHistory = interactionSelectors.selectInteractionLog(state());
    state().interactionSlice.actions.startNpcConversation('keeper', 'fixtureKeeper');
    const entry = state().interactionSlice.currentInteraction?.currentEntry;
    expect(entry?.blocks).toEqual(
      expect.arrayContaining([
        { speakerId: 'fixtureKeeper', text: 'Have not seen you around before.' },
        'Innkeeper looks up from work.',
        { speakerId: 'fixtureKeeper', text: 'Need something?' },
      ]),
    );
    expect(interactionSelectors.selectInteractionLog(state())).toEqual(poiHistory);
    read();
    expect(interactionSelectors.selectInteractionLog(state())).toHaveLength(poiHistory.length + 1);
    expect(interactionSelectors.selectInteractionLog(state()).at(-1)).toEqual(entry);
    expect(state().interactionSlice.currentInteraction?.currentEntry).toBeNull();
  });

  it('pays all costs once before reading, then spends transition time on continue', () => {
    read();
    const cost = vi.fn(() => 7);
    configureGameRng({ mode: 'random' });
    const rng = vi.spyOn(Math, 'random').mockReturnValue(0.1);
    install({
      label: 'Test',
      cost: { money: cost, stamina: 2, time: 15, items: [{ itemId: 'scrap', count: 2 }] },
      executionLimit: { total: 1 },
      check: {
        type: 'chance',
        chance: 0.5,
        onSuccess: {
          narrative: ['Результат'],
          effects: [{ type: 'addItem', itemId: 'food', count: 1 }],
          transition: { type: 'frame', frameId: 'fixtureHub:inner', time: 30 },
        },
        onFail: { narrative: ['Провал'] },
      },
    });
    const before = {
      time: state().world.currentTime,
      stamina: state().characters.byId.protagonist.stamina,
      food: count('food'),
    };
    act();
    expect(cost).toHaveBeenCalledTimes(1);
    expect(rng).toHaveBeenCalledTimes(1);
    expect(state().inventory.containers.protagonist.money).toBe(93);
    expect(count('scrap')).toBe(3);
    expect(count('food')).toBe(before.food + 1);
    expect(state().characters.byId.protagonist.stamina).toBe(before.stamina - 2);
    expect(state().world.currentTime).toBe(before.time + 15 * 60000);
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe('fixtureHub');
    expect(reading().mode).toBe('narrative');
    read();
    expect(state().world.currentTime).toBe(before.time + 45 * 60000);
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe('fixtureHub:inner');
    read();
    read();
    expect(state().world.currentTime).toBe(before.time + 45 * 60000);
    expect(cost).toHaveBeenCalledTimes(1);
    expect(rng).toHaveBeenCalledTimes(1);
    expect(
      state().interactionSlice.executionTotalsBySubject['poi:fixtureHub']?.actions[testId],
    ).toBe(1);
  });

  it('finishes a failed check with the same paid cost and no second roll', () => {
    read();
    install({
      label: 'Test',
      cost: { money: 9, time: 5 },
      check: {
        type: 'chance',
        chance: 0,
        onSuccess: {},
        onFail: { narrative: ['Не получилось.'] },
      },
    });
    const before = state().world.currentTime;
    act();
    expect(state().inventory.containers.protagonist.money).toBe(91);
    expect(state().world.currentTime).toBe(before + 5 * 60000);
    read();
    read();
    expect(state().world.currentTime).toBe(before + 5 * 60000);
    expect(state().inventory.containers.protagonist.money).toBe(91);
  });

  it('finishes without an extra click when the result has no narrative', () => {
    read();
    install({ label: 'Test', cost: { time: 3 }, result: {} });
    const before = state().world.currentTime;
    act();
    expect(state().world.currentTime).toBe(before + 3 * 60000);
    expect(reading().mode).toBe('actions');
  });

  it('does not repeat root narrative when returning from an internal Frame', () => {
    read();
    state().interactionSlice.actions.performAction('fixture:openInnerFrame');
    read();
    const length = state().interactionSlice.currentInteraction?.log.length;
    state().interactionSlice.actions.performAction('fixture:backToRoot');
    expect(state().interactionSlice.currentInteraction?.log.length).toBe(length);
    expect(reading().mode).toBe('actions');
  });

  it('keeps the original POI and result until deferred travel, with one reward', () => {
    read();
    state().world.actions.travelToPoi('fixtureTempSite');
    read();
    const before = count('scrap');
    state().interactionSlice.actions.performAction('fixture:lootAndLeave');
    expect(state().party.currentPartyPosition).toBe('fixtureTempSite');
    expect(state().poiSlice.pois.fixtureTempSite).toMatchObject({ pendingRemoval: true });
    expect(count('scrap')).toBe(before + 2);
    read();
    expect(state().party.currentPartyPosition).toBe('fixtureHub');
    expect(state().interactionSlice.currentInteraction?.poiId).toBe('fixtureHub');
    read();
    expect(count('scrap')).toBe(before + 2);
  });

  it('remembers forceExit immediately and waits through internal Frames', () => {
    read();
    state().interactionSlice.actions.startNpcConversation('keeper', 'fixtureKeeper');
    read();
    install({
      label: 'Test',
      result: {
        narrative: ['Конфликт'],
        effects: [{ type: 'modifyTension', delta: 100 }],
        transition: { type: 'frame', frameId: 'fixtureHub/keeper:inner' },
      },
    });
    act();
    expect(state().interactionSlice.currentInteraction?.pendingEvents).toEqual([
      { type: 'forceExit' },
    ]);
    read();
    read();
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe(
      'fixtureHub/keeper:inner',
    );
    install({
      label: 'Test',
      result: { effects: [{ type: 'modifyTension', delta: -100 }], transition: { type: 'root' } },
    });
    act();
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe(
      'fixtureHub/keeper:forceExit',
    );
  });

  it('preserves reading through inventory after the full Rest cost has already been paid', () => {
    read();
    const time = state().world.currentTime;
    state().characters.actions.changeStamina('protagonist', -40);
    const stamina = state().characters.byId.protagonist.stamina;
    const snapshots: { time: number; stamina: number }[] = [];
    const unsubscribe = useGameState.subscribe((next) =>
      snapshots.push({
        time: next.world.currentTime,
        stamina: next.characters.byId.protagonist.stamina,
      }),
    );
    state().interactionSlice.actions.performAction('fixture:restAtHub');
    unsubscribe();
    expect(snapshots).toEqual([{ time: time + 120 * 60000, stamina: stamina + 40 }]);
    const before = state().interactionSlice.currentInteraction;
    expect(state().world.currentTime).toBe(time + 120 * 60000);
    expect(state().characters.byId.protagonist.stamina).toBe(stamina + 40);
    state().ui.openCharacterDetails();
    state().ui.closeCharacterDetails();
    expect(state().ui.currentScreen).toBe('poiView');
    expect(state().interactionSlice.currentInteraction).toBe(before);
    expect(state().world.currentTime).toBe(time + 120 * 60000);
    read();
    expect(state().world.currentTime).toBe(time + 120 * 60000);
  });

  it('uses current reading for the speaker and removes speaker-only figures in actions mode', () => {
    read();
    state().occupancySlice.actions.assignNpcToSlot('fixtureHub', 'visitor', 'fixtureVisitorA');
    state().occupancySlice.actions.refreshOccupancy();
    state().interactionSlice.actions.startNpcConversation('visitor', 'fixtureVisitorA');
    expect(resolveInteractionPresentation(state()).figure?.npcId).toBe('fixtureVisitorA');
    read();
    expect(resolveInteractionPresentation(state()).figure).toBeUndefined();
  });

  it('keeps the resident female silhouette visible during narration and Actions', () => {
    read();
    state().interactionSlice.actions.startNpcConversation('resident', 'fixtureResident');
    expect(state().interactionSlice.currentInteraction?.npcId).toBe('fixtureResident');
    const presentation = resolveInteractionPresentation(state());
    expect(presentation.figure?.imageUrl).toBe(resolveCharacterSilhouette('female'));
    expect(presentation.portraits).toContainEqual(
      expect.objectContaining({ npcId: 'fixtureResident' }),
    );
    read();
    expect(resolveInteractionPresentation(state()).figure?.imageUrl).toBe(
      resolveCharacterSilhouette('female'),
    );
  });

  it('preserves a pending result while viewing the map and returning to the POI', () => {
    read();
    const before = state().world.currentTime;
    state().interactionSlice.actions.performAction('fixture:restAtHub');
    const pending = state().interactionSlice.currentInteraction;
    expect(reading().mode).toBe('narrative');
    state().ui.goToScreen('strategicMap');
    state().ui.goToScreen('poiView');
    expect(state().interactionSlice.currentInteraction).toBe(pending);
    expect(state().world.currentTime).toBe(before + 120 * 60000);
    read();
    expect(state().world.currentTime).toBe(before + 120 * 60000);
    expect(state().inventory.containers.protagonist.money).toBe(90);
  });

  it('resolves button money and explanations without exposing hidden Actions', () => {
    read();
    state().interactionSlice.actions.startNpcConversation('keeper', 'fixtureKeeper');
    read();
    const options = resolveInteractionOptions(state());
    const drink = options.actions.slot.find((option) => option.actionId === 'fixture:buyDrink');
    expect(drink?.moneyCost).toBeGreaterThan(0);
    expect(drink?.hints.some((hint) => hint.includes('stamina'))).toBe(true);
    expect(drink).not.toHaveProperty('time');
    expect(drink).not.toHaveProperty('chance');
  });

  it('keeps the occupied marked POI until the player confirms its exit', () => {
    read();
    state().world.actions.travelToPoi('fixtureTempSite');
    read();
    markFixturePoiForRemoval('fixtureTempSite');
    advanceToNextDay();
    expect(state().party.currentPartyPosition).toBe('fixtureTempSite');
    expect(state().poiSlice.pois.fixtureTempSite).toBeDefined();
    read();
    state().interactionSlice.actions.performAction('system:leavePoi');
    expect(state().party.currentPartyPosition).toBe('fixtureHub');
    expect(state().interactionSlice.currentInteraction?.poiId).toBe('fixtureHub');
    advanceToNextDay();
    expect(state().poiSlice.pois.fixtureTempSite).toBeUndefined();
  });

  it('keeps authored content valid', () => {
    expect(validateInitialData(createInitialDataBundle())).toEqual([]);
  });
});
