import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_DEFINITIONS } from '@/data/initial/actions';
import { CONTEXT_EXIT_FRAMES } from '@/data/initial/interactionExits';
import { INTERCEPTOR_DEFINITIONS } from '@/data/initial/interceptors';
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { useGameState } from '@/state/useGameState';
import { enterFixtureHub } from '@/systems/world/testRegionEntry';
import type { ActionDefinition } from '@/types/action.types';

import { performTestFrameAction } from './testFrameAction';

const state = () => useGameState.getState();
const read = () => state().interactionSlice.actions.continueInteraction();
const money = () => state().inventory.containers.protagonist.money;
const entryId = 'entryTest:entry';
const lateId = 'entryTest:late';
const tailId = 'entryTest:tail';
const actionId = 'entryTest:wait';
const template = POI_TEMPLATES.fixtureHub;
const act = (action: ActionDefinition) => {
  ACTION_DEFINITIONS[actionId] = action;
  performTestFrameAction(actionId);
};
const reenter = () => {
  state().world.actions.travelToPoi('fixtureOpenSite');
  read();
  state().world.actions.travelToPoi('fixtureHub');
  read();
};

beforeEach(() => {
  INTERCEPTOR_DEFINITIONS[entryId] = { result: { effects: [{ type: 'addMoney', amount: 1 }] } };
  INTERCEPTOR_DEFINITIONS[lateId] = {
    conditions: [{ type: 'questVar', questId: 'fixtureQuest', key: 'ready', equals: true }],
    result: { effects: [{ type: 'addMoney', amount: 7 }] },
  };
  POI_TEMPLATES.fixtureHub = { ...template, interceptorIds: [entryId, lateId] };
  useGameState.setState(useGameState.getInitialState(), true);
  state().characters.actions.resetProtagonist();
  state().world.actions.startNewGame();
  state().occupancySlice.actions.assignNpcToSlot('fixtureHub', 'visitor', 'fixtureVisitorA');
  state().inventory.actions.modifyMoney('protagonist', 100);
  enterFixtureHub();
  read();
});

afterEach(() => {
  delete INTERCEPTOR_DEFINITIONS[entryId];
  delete INTERCEPTOR_DEFINITIONS[lateId];
  delete INTERCEPTOR_DEFINITIONS[tailId];
  delete ACTION_DEFINITIONS[actionId];
  POI_TEMPLATES.fixtureHub = template;
});

describe('Interceptors belong to an entry', () => {
  it('rejects a root addressed by an Action or Interceptor frame transition', () => {
    const transition = { type: 'frame', frameId: 'fixtureHub/keeper' } as const;
    expect(() => act({ label: 'Enter', result: { transition } })).toThrow(transition.frameId);
    INTERCEPTOR_DEFINITIONS[entryId] = { result: { transition } };
    expect(reenter).toThrow(transition.frameId);
  });

  it('keeps one history while entering and leaving an NPC conversation', () => {
    const poiHistory = state().interactionSlice.currentInteraction?.log;
    state().interactionSlice.actions.startNpcConversation('keeper', 'fixtureKeeper');
    expect(state().interactionSlice.currentInteraction?.log).toEqual(poiHistory);
    read();
    const conversationHistory = state().interactionSlice.currentInteraction?.log;
    state().interactionSlice.actions.endNpcConversation();
    expect(state().interactionSlice.currentInteraction?.currentEntry).toBeNull();
    read();
    expect(state().interactionSlice.currentInteraction?.log).toEqual(conversationHistory);
    expect(state().interactionSlice.currentInteraction).toMatchObject({
      poiId: 'fixtureHub',
      activeFrameId: 'fixtureHub',
    });
    expect(state().interactionSlice.currentInteraction?.npcId).toBeUndefined();
    expect(state().interactionSlice.currentInteraction?.slotId).toBeUndefined();
    expect(money()).toBe(101);
  });

  it.each([
    ['work', 'keeper', 'fixtureKeeper'],
    ['home', 'resident', 'fixtureResident'],
  ] as const)(
    'starts the %s NPC entry only when the NPC identity changes',
    (group, slotId, npcId) => {
      INTERCEPTOR_DEFINITIONS[tailId] = { result: { effects: [{ type: 'addMoney', amount: 3 }] } };
      POI_TEMPLATES.fixtureHub = {
        ...POI_TEMPLATES.fixtureHub,
        npcSlots: {
          ...template.npcSlots,
          [group]: template.npcSlots?.[group]?.map((slot) => ({
            ...slot,
            interceptorIds: [...(slot.interceptorIds ?? []), tailId],
          })),
        },
      };

      state().interactionSlice.actions.startNpcConversation(slotId, npcId);
      expect(money()).toBe(104);
      const interaction = state().interactionSlice.currentInteraction;
      state().interactionSlice.actions.startNpcConversation(slotId, npcId);
      expect(state().interactionSlice.currentInteraction).toBe(interaction);
      expect(money()).toBe(104);
      read();

      state().interactionSlice.actions.endNpcConversation();
      read();
      expect(money()).toBe(104);
      expect(state().npcSlice.byId[npcId].timesMet).toBe(1);
      state().interactionSlice.actions.startNpcConversation(slotId, npcId);
      expect(money()).toBe(107);
    },
  );

  it.each([300, 1440, 2880])(
    'does not repeat entry events after %i minutes inside a POI',
    (minutes) => {
      expect(money()).toBe(101);
      state().world.actions.changeTime(minutes);
      read();
      expect(money()).toBe(101);
      expect(state().interactionSlice.currentInteraction?.pendingEvents).toEqual([]);
      reenter();
      expect(money()).toBe(102);
    },
  );

  it('defers newly eligible events until re-entry instead of collecting them after Action time', () => {
    act({
      label: 'Wait',
      cost: { time: 300 },
      result: {
        narrative: ['Several hours pass.'],
        effects: [{ type: 'setQuestVar', questId: 'fixtureQuest', key: 'ready', value: true }],
      },
    });
    expect(money()).toBe(101);
    read();
    expect(money()).toBe(101);
    reenter();
    expect(money()).toBe(109);
  });

  it('does not create entry events during a timed local transition or return to root', () => {
    act({
      label: 'Wait',
      cost: { time: 300 },
      result: {
        narrative: ['Waiting.'],
        transition: { type: 'frame', frameId: 'fixtureHub:inner', time: 300 },
      },
    });
    read();
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe('fixtureHub:inner');
    read();
    state().interactionSlice.actions.performAction('fixture:backToRoot');
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe('fixtureHub');
    expect(money()).toBe(101);
  });

  it('preserves the remaining entry snapshot through time and resumes it after the event Frame', () => {
    INTERCEPTOR_DEFINITIONS[entryId] = {
      priority: 200,
      executionLimit: { total: 1 },
      result: { transition: { type: 'frame', frameId: 'fixtureHub:inner' } },
    };
    INTERCEPTOR_DEFINITIONS[tailId] = { result: { effects: [{ type: 'addMoney', amount: 3 }] } };
    POI_TEMPLATES.fixtureHub = { ...template, interceptorIds: [entryId, tailId, lateId] };
    reenter();
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe('fixtureHub:inner');
    const queue = [{ type: 'interceptor', interceptorId: tailId }];
    expect(state().interactionSlice.currentInteraction?.pendingEvents).toEqual(queue);
    state().world.actions.changeTime(300);
    expect(state().interactionSlice.currentInteraction?.pendingEvents).toEqual(queue);
    act({
      label: 'Continue',
      result: {
        effects: [{ type: 'setQuestVar', questId: 'fixtureQuest', key: 'ready', value: true }],
        transition: { type: 'root' },
      },
    });
    expect(money()).toBe(104);
    expect(state().interactionSlice.currentInteraction?.pendingEvents).toEqual([]);
  });

  it.each([
    'command',
    'transition',
    'departure',
    'actionCost',
    'timedTransition',
    'forceExit',
  ] as const)('does not treat a return from an NPC via %s as a new POI entry', (reason) => {
    const keeperLeaves =
      reason === 'departure' || reason === 'actionCost' || reason === 'timedTransition';
    const slotId = keeperLeaves ? 'keeper' : 'visitor';
    const npcId = keeperLeaves ? 'fixtureKeeper' : 'fixtureVisitorA';
    state().interactionSlice.actions.startNpcConversation(slotId, npcId);
    read();
    switch (reason) {
      case 'command':
        state().interactionSlice.actions.endNpcConversation();
        break;
      case 'transition':
        state().interactionSlice.actions.performAction('fixture:leaveSlot');
        break;
      case 'departure':
        state().world.actions.changeTime(12 * 60);
        break;
      case 'actionCost':
        act({
          label: 'Wait',
          cost: { time: 12 * 60 },
          result: {
            narrative: ['The shift has ended.'],
            transition: { type: 'frame', frameId: 'fixtureHub/keeper:inner' },
          },
        });
        read();
        read();
        break;
      case 'timedTransition':
        act({
          label: 'Wait',
          result: {
            narrative: ['Waiting for the keeper.'],
            transition: { type: 'frame', frameId: 'fixtureHub/keeper:inner', time: 12 * 60 },
          },
        });
        read();
        read();
        break;
      case 'forceExit':
        act({ label: 'Conflict', result: { effects: [{ type: 'modifyTension', delta: 100 }] } });
        break;
    }
    if (keeperLeaves) {
      expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe(
        CONTEXT_EXIT_FRAMES.npcLeft,
      );
      expect(state().npcSlice.byId[npcId].timesMet).toBe(0);
      read();
      state().interactionSlice.actions.performAction('system:endUnavailableConversation');
    }
    expect(state().interactionSlice.currentInteraction?.npcId).toBeUndefined();
    expect(state().interactionSlice.currentInteraction?.poiId).toBe('fixtureHub');
    expect(state().interactionSlice.currentInteraction?.currentEntry).toBeNull();
    expect(state().npcSlice.byId[npcId].timesMet).toBe(1);
    expect(money()).toBe(101);
  });

  it('rolls entry appearance only on entry, including after the daily cache expires', () => {
    const appearance = vi.fn(() => 0);
    INTERCEPTOR_DEFINITIONS[entryId] = { appearanceChance: appearance, result: {} };
    reenter();
    expect(appearance).toHaveBeenCalledTimes(1);
    state().world.actions.changeTime(2 * 1440);
    read();
    expect(appearance).toHaveBeenCalledTimes(1);
    reenter();
    expect(appearance).toHaveBeenCalledTimes(2);
  });

  it('retains a scheduled forceExit through a new day and executes it on return to root', () => {
    state().interactionSlice.actions.startNpcConversation('keeper', 'fixtureKeeper');
    read();
    act({
      label: 'Conflict',
      result: {
        effects: [{ type: 'modifyTension', delta: 100 }],
        transition: { type: 'frame', frameId: 'fixtureHub/keeper:inner' },
      },
    });
    read();
    state().world.actions.changeTime(1440);
    expect(state().interactionSlice.currentInteraction?.pendingEvents).toEqual([
      { type: 'forceExit' },
    ]);
    state().interactionSlice.actions.performAction('fixture:backToRoot');
    expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe(
      'fixtureHub/keeper:forceExit',
    );
    expect(money()).toBe(101);
  });
});
