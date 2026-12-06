import { QUEST_DEFINITIONS } from '@/data/initial/quests';
import type { StoreState } from '@/state/useGameState';
import { applyEffects } from '@/systems/effects/applyEffects';
import type { QuestTimeLimit } from '@/types/questContent.types';
import type { RunningQuestRuntime } from '@/types/questRuntime.types';
import { isRunningQuest } from '@/types/questRuntime.types';

export const EXPIRED_TIMER_JOURNAL_ENTRY = 'Срок истёк';

function expireTimer(
  state: StoreState,
  quest: RunningQuestRuntime,
  timeLimit: QuestTimeLimit,
): void {
  if (timeLimit.showInJournal) quest.journalEntries.push(EXPIRED_TIMER_JOURNAL_ENTRY);
  applyEffects(state, timeLimit.onExpire);
}

export function tickQuestTimers(state: StoreState): void {
  const quests = state.questSlice.questsById;
  const questIds = Object.keys(quests);

  // Отсчитываем день до первого onExpire. Созданные им таймеры сохранят полный срок.
  for (const questId of questIds) {
    const quest = quests[questId];
    if (!isRunningQuest(quest)) continue;
    if (quest.stageDaysLeft !== undefined) quest.stageDaysLeft -= 1;
    if (quest.status === 'active' && quest.questDaysLeft !== undefined) quest.questDaysLeft -= 1;
  }

  // Предыдущий блок мог сменить стадию другого квеста и заменить её счётчик.
  for (const questId of questIds) {
    const quest = quests[questId];
    if (!isRunningQuest(quest) || quest.stageDaysLeft !== 0) continue;
    delete quest.stageDaysLeft;
    // Счётчик создаётся из timeLimit текущей стадии при её инициализации или смене.
    expireTimer(state, quest, QUEST_DEFINITIONS[questId].stages[quest.stageId].timeLimit!);
  }

  for (const questId of questIds) {
    const quest = quests[questId];
    if (quest.status !== 'active' || quest.questDaysLeft !== 0) continue;
    delete quest.questDaysLeft;
    // createQuestRuntime создаёт общий счётчик только для квеста с timeLimit.
    expireTimer(state, quest, QUEST_DEFINITIONS[questId].timeLimit!);
  }
}
