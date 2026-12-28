import { expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import { validateInitialData } from '@/systems/validation/validateInitialData';
import type { ActionDefinition } from '@/types/action.types';

function checkAction(probe: ActionDefinition) {
  const bundle = createInitialDataBundle();
  return validateInitialData({ ...bundle, actions: { ...bundle.actions, probe } });
}

it('reports bad references at their exact source within a checked action', () => {
  const issues = checkAction({
    label: 'Probe',
    conditions: [
      { type: 'affection', min: 0 },
      { type: 'timesMet', npcId: 'unknownNpc', min: 1 },
      {
        type: 'defeated',
        enemyTypeId: 'unknownEnemy',
        baselineFromVar: { questId: 'unknownQuest', key: 'start' },
      },
    ],
    requirements: [{ type: 'item', itemId: 'unknownItem' }],
    cost: { items: [{ itemId: 'unknownItem', count: 1 }] },
    check: {
      type: 'chance',
      chance: 1,
      onSuccess: [
        { weight: 1, result: { effects: [{ type: 'addItem', itemId: 'unknownItem', count: 1 }] } },
      ],
      onFail: { effects: [{ type: 'failQuest', questId: 'unknownQuest' }] },
    },
  });
  expect(issues.map(({ path }) => path)).toEqual([
    'ACTION_DEFINITIONS.probe.conditions[1]',
    'ACTION_DEFINITIONS.probe.conditions[2]',
    'ACTION_DEFINITIONS.probe.conditions[2].baselineFromVar',
    'ACTION_DEFINITIONS.probe.requirements[0]',
    'ACTION_DEFINITIONS.probe.cost.items[0]',
    'ACTION_DEFINITIONS.probe.check.onSuccess[0].result.effects[0]',
    'ACTION_DEFINITIONS.probe.check.onFail.effects[0]',
  ]);
});

it('checks static chances, limits and the sum of weights independently', () => {
  const issues = checkAction({
    label: 'Probe',
    appearanceChance: 0,
    executionLimit: { perDay: 0, total: 1 },
    check: {
      type: 'chance',
      chance: 1.1,
      onSuccess: [{ weight: 0, result: {} }],
      onFail: [
        { weight: 0, result: {} },
        { weight: 1, result: {} },
      ],
    },
  });
  expect(issues.map(({ path }) => path)).toEqual([
    'ACTION_DEFINITIONS.probe.check.chance',
    'ACTION_DEFINITIONS.probe.executionLimit.perDay',
    'ACTION_DEFINITIONS.probe.check.onSuccess',
  ]);
});

it('leaves dynamic chances and weights to the executor', () => {
  const dynamic = () => {
    throw new Error('Requires an ActionContext');
  };
  expect(
    checkAction({
      label: 'Probe',
      appearanceChance: dynamic,
      result: [
        { weight: 0, result: {} },
        { weight: dynamic, result: {} },
      ],
    }),
  ).toEqual([]);
});

it.each([NaN, Infinity, -Infinity, -1])(
  'rejects invalid static weight %s next to a formula',
  (weight) => {
    const issues = checkAction({
      label: 'Probe',
      result: [
        { weight: () => 1, result: {} },
        { weight, result: {} },
      ],
    });
    expect(issues).toEqual([
      { path: 'ACTION_DEFINITIONS.probe.result[1].weight', message: expect.any(String) },
    ]);
  },
);

it('rejects a non-finite total even when all weights are finite', () => {
  const entry = { weight: Number.MAX_VALUE, result: {} };
  expect(checkAction({ label: 'Probe', result: [entry, entry] })).toEqual([
    { path: 'ACTION_DEFINITIONS.probe.result', message: expect.stringContaining('Суммарный вес') },
  ]);
});
