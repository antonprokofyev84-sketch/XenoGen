import { describe, expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import type { Effect, QuestTimerEffect } from '@/types/gameEffect.types';
import { CURRENT_POI_TARGET } from '@/types/gameEffect.types';

import { validateInitialData } from './validateInitialData';

function validateTimers(onExpire: Effect[]) {
  const bundle = createInitialDataBundle();
  // Внешние данные могут содержать эффекты, требующие контекста сцены.
  const timeLimit = { days: 1, showInJournal: false, onExpire: onExpire as QuestTimerEffect[] };
  return validateInitialData({
    ...bundle,
    quests: {
      ...bundle.quests,
      delivery: {
        name: 'Delivery',
        description: 'Deliver the parcel.',
        timeLimit,
        stages: { initialStage: {}, deliver: { timeLimit } },
      },
    },
  });
}

describe('Quest and stage timer effects', () => {
  it('reports the index and type of every effect that needs the current POI or NPC', () => {
    const invalid: Effect[] = [
      { type: 'markCurrentPoiForRemoval' },
      { type: 'modifyTension', delta: 1 },
      { type: 'changeRegionParameter', cellParam: 'threat', delta: 1 },
      { type: 'setPoiEntryDisabled', poiId: CURRENT_POI_TARGET, isDisabled: true },
      { type: 'disablePoiEntryForDays', poiId: CURRENT_POI_TARGET, days: 1 },
    ];
    const issues = validateTimers([{ type: 'addMoney', amount: 5 }, ...invalid]);
    const timers = ['QUEST_DEFINITIONS.delivery', 'QUEST_DEFINITIONS.delivery.stages.deliver'];
    expect(issues).toEqual(
      timers.flatMap((path) =>
        invalid.map((effect, index) => ({
          path: `${path}.timeLimit.onExpire[${index + 1}]`,
          message: expect.stringContaining(effect.type),
        })),
      ),
    );
  });

  it('accepts explicit POI targets and ordinary quest effects', () => {
    expect(
      validateTimers([
        { type: 'setPoiEntryDisabled', poiId: 'fixtureOpenSite', isDisabled: true },
        { type: 'disablePoiEntryForDays', poiId: 'fixtureOpenSite', days: 2 },
        { type: 'failQuest', questId: 'delivery' },
      ]),
    ).toEqual([]);
  });

  it('rejects unknown POI ids and ids of map cells as entry targets', () => {
    const issues = validateTimers([
      { type: 'setPoiEntryDisabled', poiId: 'missingPoi', isDisabled: true },
      { type: 'disablePoiEntryForDays', poiId: '0-0', days: 1 },
    ]);
    const timers = ['QUEST_DEFINITIONS.delivery', 'QUEST_DEFINITIONS.delivery.stages.deliver'];
    expect(issues).toEqual(
      timers.flatMap((path) =>
        ['missingPoi', '0-0'].map((poiId, index) => ({
          path: `${path}.timeLimit.onExpire[${index}].poiId`,
          message: expect.stringContaining(poiId),
        })),
      ),
    );
  });
});

it('points to the invalid POI reference in direct and weighted Action results', () => {
  const bundle = createInitialDataBundle();
  const effect: Effect = { type: 'setPoiEntryDisabled', poiId: 'missingPoi', isDisabled: true };

  expect(
    validateInitialData({
      ...bundle,
      actions: {
        ...bundle.actions,
        lockDirect: { label: 'Lock', result: { effects: [effect] } },
        lockWeighted: {
          label: 'Lock',
          result: [{ weight: 1, result: { effects: [effect] } }],
        },
      },
    }),
  ).toEqual([
    {
      path: 'ACTION_DEFINITIONS.lockDirect.result.effects[0].poiId',
      message: expect.stringContaining(effect.poiId),
    },
    {
      path: 'ACTION_DEFINITIONS.lockWeighted.result[0].result.effects[0].poiId',
      message: expect.stringContaining(effect.poiId),
    },
  ]);
});
