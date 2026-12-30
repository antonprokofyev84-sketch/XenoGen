import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { QUEST_DEFINITIONS } from '@/data/initial/quests';
import { useGameState } from '@/state/useGameState';
import { configureGameRng } from '@/systems/rolls/rng';
import { canEnterPoi } from '@/systems/world/poiEntry';
import type { QuestTimerEffect, SetQuestStageEffect } from '@/types/gameEffect.types';
import type { QuestDefinition, QuestTimeLimit } from '@/types/questContent.types';

import { EXPIRED_TIMER_JOURNAL_ENTRY } from './questTimers';

const state = () => useGameState.getState();
const questId = 'timedDelivery';
const quest = () => state().questSlice.questsById[questId];
const advanceDays = (days: number) => state().world.actions.changeTime(days * 24 * 60);
const setStage = (stageId: string): SetQuestStageEffect => ({
  type: 'setQuestStage',
  questId,
  stageId,
});
const oneDay = (...onExpire: QuestTimerEffect[]): QuestTimeLimit => ({
  days: 1,
  showInJournal: true,
  onExpire,
});

function startDelivery(stages: QuestDefinition['stages'], timeLimit: QuestTimeLimit) {
  QUEST_DEFINITIONS[questId] = {
    name: 'Timed delivery',
    description: 'Deliver the parcel.',
    stages: { initialStage: { timeLimit: oneDay(setStage('deliver')) }, ...stages },
    timeLimit,
  };
  state().world.actions.startNewGame();
}

beforeEach(() => {
  useGameState.setState(useGameState.getInitialState(), true);
  state().characters.actions.resetProtagonist();
});

afterEach(() => {
  delete QUEST_DEFINITIONS[questId];
  delete QUEST_DEFINITIONS.courierOffer;
});

describe('Quest timers at the day boundary', () => {
  it('counts a quest entry ban from the following midnight', ({ onTestFinished }) => {
    configureGameRng({ mode: 'seeded', seed: 812 });
    onTestFinished(() => configureGameRng({ mode: 'random' }));
    const poiId = 'fixtureOpenSite';
    startDelivery(
      { deliver: { description: 'Deliver the parcel.' } },
      oneDay({ type: 'disablePoiEntryForDays', poiId, days: 2 }, { type: 'failQuest', questId }),
    );
    const details = () => state().poiSlice.pois[poiId].details;
    advanceDays(2);
    expect(details()).toHaveProperty('entryDisabledDaysLeft', 2);
    advanceDays(1);
    expect(details()).toHaveProperty('entryDisabledDaysLeft', 1);
    expect(canEnterPoi(state(), poiId)).toBe(false);
    advanceDays(1);
    expect(details()).not.toHaveProperty('entryDisabledDaysLeft');
    expect(canEnterPoi(state(), poiId)).toBe(true);
  });

  it('continues a timer block after its known POI target has expired', () => {
    startDelivery(
      {
        deliver: {
          timeLimit: {
            ...oneDay(
              { type: 'setPoiEntryDisabled', poiId: 'fixtureTempSite', isDisabled: true },
              { type: 'disablePoiEntryForDays', poiId: 'fixtureTempSite', days: 1 },
              { type: 'addMoney', amount: 7 },
              { type: 'completeQuest', questId },
            ),
            days: 2,
          },
        },
      },
      { ...oneDay({ type: 'failQuest', questId }), days: 5 },
    );

    advanceDays(2);
    expect(state().poiSlice.pois.fixtureTempSite).toBeUndefined();
    const before = state();
    expect(quest()).toMatchObject({ status: 'active', stageDaysLeft: 1 });

    advanceDays(1);
    expect(quest().status).toBe('completed');
    expect(state().world.currentTime).toBe(before.world.currentTime + 24 * 60 * 60_000);
    expect(state().inventory.containers.protagonist.money).toBe(
      before.inventory.containers.protagonist.money + 7,
    );
  });

  it('runs the whole stage block and cancels the quest deadline when the stage completes the quest', () => {
    startDelivery(
      {
        deliver: {
          timeLimit: oneDay({ type: 'completeQuest', questId }, { type: 'addMoney', amount: 7 }),
        },
      },
      oneDay({ type: 'addMoney', amount: 100 }, { type: 'failQuest', questId }),
    );
    advanceDays(1);
    const journal = quest().journalEntries;
    const money = state().inventory.containers.protagonist.money;
    const start = state().world.currentTime;
    advanceDays(2);
    expect(quest()).toMatchObject({
      status: 'completed',
      journalEntries: [...journal, EXPIRED_TIMER_JOURNAL_ENTRY],
    });
    expect(state().inventory.containers.protagonist.money).toBe(money + 7);
    expect(state().world.currentTime).toBe(start + 2 * 24 * 60 * 60_000);
  });

  it('applies the quest deadline after a stage change on the same day', () => {
    startDelivery(
      {
        deliver: { timeLimit: oneDay(setStage('report')) },
        report: { description: 'Report back.' },
      },
      oneDay({ type: 'failQuest', questId }),
    );
    advanceDays(1);
    const journal = quest().journalEntries;
    advanceDays(1);
    expect(quest()).toMatchObject({
      status: 'failed',
      journalEntries: [
        ...journal,
        EXPIRED_TIMER_JOURNAL_ENTRY,
        'Report back.',
        EXPIRED_TIMER_JOURNAL_ENTRY,
      ],
    });
  });

  it('starts counting a new stage and a newly active quest on the following day', () => {
    startDelivery(
      {
        deliver: { timeLimit: oneDay(setStage('report')) },
        report: { timeLimit: oneDay({ type: 'completeQuest', questId }) },
      },
      { ...oneDay({ type: 'failQuest', questId }), days: 3 },
    );
    advanceDays(1);
    expect(quest()).toMatchObject({ stageId: 'deliver', stageDaysLeft: 1, questDaysLeft: 3 });
    advanceDays(1);
    expect(quest()).toMatchObject({ stageId: 'report', stageDaysLeft: 1, questDaysLeft: 2 });
    advanceDays(1);
    expect(quest().status).toBe('completed');
  });

  it('discards an expired stage if another quest replaces it before its turn', () => {
    QUEST_DEFINITIONS.courierOffer = {
      name: 'Courier offer',
      description: 'Offer a different job.',
      stages: { initialStage: { timeLimit: oneDay(setStage('report')) } },
    };
    startDelivery(
      { deliver: {}, report: { timeLimit: oneDay({ type: 'completeQuest', questId }) } },
      oneDay({ type: 'failQuest', questId }),
    );
    advanceDays(1);
    expect(quest()).toMatchObject({
      stageId: 'report',
      stageDaysLeft: 1,
      questDaysLeft: 1,
      journalEntries: ['Deliver the parcel.'],
    });
  });
});
