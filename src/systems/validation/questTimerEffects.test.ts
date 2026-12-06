import { describe, expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import type { Effect } from '@/types/gameEffect.types';
import { CURRENT_POI_TARGET } from '@/types/gameEffect.types';

import { validateInitialData } from './validateInitialData';

function validateTimers(onExpire: Effect[]) {
  const bundle = createInitialDataBundle();
  const timeLimit = { days: 1, showInJournal: false, onExpire };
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
});
