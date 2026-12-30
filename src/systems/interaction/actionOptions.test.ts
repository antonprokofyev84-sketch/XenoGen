import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_DEFINITIONS } from '@/data/initial/actions';
import { FRAME_DEFINITIONS } from '@/data/initial/frames';
import { useGameState } from '@/state/useGameState';
import * as conditions from '@/systems/interaction/conditions';
import { resolveInteractionOptions } from '@/systems/interaction/resolveOptions';
import { enterFixtureHub } from '@/systems/world/testRegionEntry';
import { advanceToNextDay } from '@/systems/world/testWorldTime';
import type { ActionDefinition } from '@/types/action.types';
import type { ActionCondition } from '@/types/condition.types';

const state = () => useGameState.getState();
const actionId = 'optionsTest:action';
const subjectKey = 'poi:fixtureHub';
const rootFrame = FRAME_DEFINITIONS.fixtureHub;
const install = (action: ActionDefinition) => {
  ACTION_DEFINITIONS[actionId] = action;
  FRAME_DEFINITIONS.fixtureHub = {
    ...rootFrame,
    actionIds: [...(rootFrame.actionIds ?? []), actionId],
  };
};
const option = () =>
  resolveInteractionOptions(state()).actions.frame.find((action) => action.actionId === actionId);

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
  state().interactionSlice.actions.continueInteraction();
});

afterEach(() => {
  delete ACTION_DEFINITIONS[actionId];
  FRAME_DEFINITIONS.fixtureHub = rootFrame;
  vi.restoreAllMocks();
});

describe('Action options and explanations', () => {
  it('evaluates preview costs and requirements once and describes each requirement once', () => {
    const money = vi.fn(() => 7);
    const stamina = vi.fn(() => 2);
    const time = vi.fn(() => 30);
    const count = vi.fn(() => 2);
    const failed: ActionCondition = { type: 'stat', statId: 'will', min: 999 };
    const met: ActionCondition = { type: 'stat', statId: 'str', min: 0 };
    const evaluate = vi.spyOn(conditions, 'evaluateCondition');
    install({
      label: 'Test',
      category: 'rest',
      requirements: [failed, met],
      cost: { money, stamina, time, items: [{ itemId: 'scrap', count }] },
      result: {},
    });

    const resolved = option();
    expect(resolved).toMatchObject({ moneyCost: 7, isDisabled: true, category: 'rest' });
    for (const resolve of [money, stamina, time, count]) expect(resolve).toHaveBeenCalledTimes(1);
    for (const condition of [failed, met]) {
      expect(evaluate.mock.calls.filter((call) => call[1] === condition)).toHaveLength(1);
    }
    expect(resolved?.disabledReasons.filter((line) => line.includes('Willpower'))).toHaveLength(1);
    expect(resolved?.hints.some((line) => line.includes('Willpower'))).toBe(false);
    expect(resolved?.hints.filter((line) => line.includes('Strength'))).toHaveLength(1);
    expect(state().inventory.containers.protagonist.money).toBe(100);

    const before = state();
    before.interactionSlice.actions.performAction(actionId);
    expect(state()).toBe(before);
  });

  it('shows one explanation for parallel quest requirements with identical descriptions', () => {
    install({
      label: 'Report back',
      requirements: [
        { type: 'questVar', questId: 'fixtureQuest', key: 'askedBob', equals: true },
        { type: 'questVar', questId: 'fixtureQuest', key: 'askedLena', equals: true },
      ],
      result: {},
    });

    const resolved = option();
    expect(resolved?.isDisabled).toBe(true);
    expect(resolved?.disabledReasons).toEqual(['Required: Quest requirement']);
  });

  it('only counts victories after accepting the quest when reporting back', () => {
    const { recordDefeat } = state().statsSlice.actions;
    const { performAction, continueInteraction } = state().interactionSlice.actions;
    recordDefeat('youngScavenger', 3);
    install(ACTION_DEFINITIONS['fixture:acceptQuest']);
    performAction(actionId);
    continueInteraction();
    install(ACTION_DEFINITIONS['fixture:askKeeperAboutSite']);
    performAction(actionId);
    install(ACTION_DEFINITIONS['fixture:reportQuest']);

    recordDefeat('youngScavenger');
    expect(option()).toMatchObject({ isDisabled: true });
    recordDefeat('youngScavenger');
    expect(option()).toMatchObject({ isDisabled: false });
    performAction(actionId);
    expect(state().questSlice.questsById.fixtureQuest.status).toBe('completed');
  });

  it('requires both keeper affection and player trade skill to show a barter offer', () => {
    install({
      label: 'Barter',
      conditions: [
        { type: 'affection', npcId: 'fixtureKeeper', min: 10 },
        { type: 'timesMet', npcId: 'fixtureKeeper', exact: 0 },
        { type: 'skill', skillId: 'trade', min: 20 },
        { type: 'item', itemId: 'scrap', min: 5 },
      ],
      result: {},
    });
    state().characters.actions.setSkill('protagonist', 'trade', 19);
    expect(option()).toBeUndefined();
    state().characters.actions.setSkill('protagonist', 'trade', 20);
    expect(option()).toMatchObject({ isDisabled: false });
    state().npcSlice.actions.setNpcAffection('fixtureKeeper', 9);
    expect(option()).toBeUndefined();
  });

  it.each(['conditions', 'appearanceChance'] as const)(
    'hides an Action rejected by %s before evaluating its cost',
    (reason) => {
      const money = vi.fn(() => 7);
      install({
        label: 'Hidden',
        cost: { money },
        result: {},
        conditions:
          reason === 'conditions' ? [{ type: 'stat', statId: 'will', min: 999 }] : undefined,
        appearanceChance: reason === 'appearanceChance' ? 0.5 : undefined,
      });
      if (reason === 'appearanceChance') {
        useGameState.setState(
          produce(state(), (draft) => {
            const memory = (draft.interactionSlice.dailyMemoryBySubject[subjectKey] ??= {
              actions: {},
              interceptors: {},
            });
            memory.actions[actionId] = { appeared: false };
          }),
        );
      }

      expect(option()).toBeUndefined();
      const before = state();
      before.interactionSlice.actions.performAction(actionId);
      expect(state()).toBe(before);
      expect(money).not.toHaveBeenCalled();
    },
  );

  it('keeps daily and total limits distinct when a new day clears daily memory', () => {
    install({ label: 'Limited', executionLimit: { perDay: 3, total: 7 }, result: {} });
    useGameState.setState(
      produce(state(), (draft) => {
        const memory = (draft.interactionSlice.dailyMemoryBySubject[subjectKey] ??= {
          actions: {},
          interceptors: {},
        });
        memory.actions[actionId] = { executions: 3 };
        draft.interactionSlice.executionTotalsBySubject[subjectKey] = {
          actions: { [actionId]: 5 },
          interceptors: {},
        };
      }),
    );

    expect(option()).toMatchObject({ isDisabled: true });
    expect(option()?.hints).toEqual(
      expect.arrayContaining(['Attempts left today: 0', 'Total attempts left: 2']),
    );
    const before = state();
    before.interactionSlice.actions.performAction(actionId);
    expect(state()).toBe(before);

    advanceToNextDay();
    expect(option()).toMatchObject({ isDisabled: false });
    expect(option()?.hints).toEqual(
      expect.arrayContaining(['Attempts left today: 3', 'Total attempts left: 2']),
    );

    const { performAction } = state().interactionSlice.actions;
    performAction(actionId);
    performAction(actionId);
    expect(option()).toMatchObject({ isDisabled: true });
    expect(option()?.hints).toEqual(
      expect.arrayContaining(['Attempts left today: 1', 'Total attempts left: 0']),
    );
    const exhausted = state();
    performAction(actionId);
    expect(state()).toBe(exhausted);
  });

  it('explains all resource shortages without paying the previewed cost', () => {
    install({
      label: 'Expensive',
      cost: { money: 150, stamina: 999, items: [{ itemId: 'scrap', count: 6 }] },
      result: {},
    });
    const resolved = option();
    expect(resolved).toMatchObject({ moneyCost: 150, isDisabled: true });
    expect(resolved?.disabledReasons).toHaveLength(3);
    const before = state();
    before.interactionSlice.actions.performAction(actionId);
    expect(state()).toBe(before);
    expect(state().inventory.containers.protagonist.money).toBe(100);
    expect(
      state().inventory.containers.protagonist.items.find((item) => item.templateId === 'scrap')
        ?.quantity,
    ).toBe(5);
  });

  it('requires an Action source and pays the cost resolved by the command once', () => {
    const money = vi.fn(() => 7);
    ACTION_DEFINITIONS[actionId] = { label: 'Test', cost: { money }, result: {} };
    const before = state();
    before.interactionSlice.actions.performAction(actionId);
    before.interactionSlice.actions.performAction('unknownAction');
    expect(state()).toBe(before);
    expect(money).not.toHaveBeenCalled();

    install(ACTION_DEFINITIONS[actionId]);
    state().interactionSlice.actions.performAction(actionId);
    expect(money).toHaveBeenCalledTimes(1);
    expect(state().inventory.containers.protagonist.money).toBe(93);
  });

  it('checks and pays the combined cost when an item appears twice', () => {
    install({
      label: 'Combined price',
      cost: {
        items: [
          { itemId: 'scrap', count: 3 },
          { itemId: 'scrap', count: 3 },
        ],
      },
      result: { effects: [{ type: 'addMoney', amount: 7 }] },
    });
    const before = state();
    expect(option()).toMatchObject({ isDisabled: true });
    before.interactionSlice.actions.performAction(actionId);
    expect(state()).toBe(before);

    state().inventory.actions.addItem('protagonist', {
      templateId: 'scrap',
      type: 'resource',
      rarity: 'common',
      quantity: 1,
    });
    expect(option()).toMatchObject({ isDisabled: false });
    state().interactionSlice.actions.performAction(actionId);
    expect(state().inventory.containers.protagonist.money).toBe(107);
    expect(
      state().inventory.containers.protagonist.items.some((item) => item.templateId === 'scrap'),
    ).toBe(false);
  });

  it('rolls back payment and limits when all resolved result weights are zero', () => {
    install({
      label: 'Invalid outcome',
      cost: { money: 7, time: 30, items: [{ itemId: 'scrap', count: 2 }] },
      executionLimit: { perDay: 1, total: 1 },
      result: [{ weight: () => 0, result: {} }],
    });
    const before = state();

    expect(() => before.interactionSlice.actions.performAction(actionId)).toThrow(
      `Action "${actionId}" не выбрал результат`,
    );
    expect(state()).toBe(before);
  });

  it.each([
    [{ type: 'modifyTension', delta: 5 }, 'modifyTension: эффект требует slot/NPC-контекст'],
    [
      { type: 'setPoiEntryDisabled', poiId: 'missingPoi', isDisabled: true },
      'не разрешается POI "missingPoi"',
    ],
    [{ type: 'removeItem', itemId: 'missingItem', count: 1 }, 'неизвестный предмет "missingItem"'],
  ] as const)('rolls back the Action when an effect has an invalid target', (effect, message) => {
    install({ label: 'Invalid effect', cost: { money: 7 }, result: { effects: [effect] } });
    const before = state();

    expect(() => before.interactionSlice.actions.performAction(actionId)).toThrow(message);
    expect(state()).toBe(before);
  });
});
