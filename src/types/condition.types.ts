/**
 * Какие условия можно записать для действия или события входа в сцену.
 * Исполнение находится в systems/interaction/conditions.ts, проверка авторских
 * данных — в systems/validation/validateInteractionRules.ts.
 */
import type { MainStatKey, SkillKey } from './character.types';
import type { NumericComparison } from './common.types';
import type { GroupReaction } from './groupReaction.types';
import type { EnemyTypeId, FactionId, ItemId, NpcId, QuestId } from './ids.types';
import type { RegionParameterKey } from './region.types';

/**
 * Все условия одного списка должны выполняться. Невыполненные conditions
 * скрывают действие или исключают событие из очереди. Невыполненные requirements
 * оставляют действие видимым и позволяют показать причину недоступности.
 */
export type QuestVarValue = boolean | number | string;

/** Ссылка на переменную конкретного квеста. */
export interface QuestVarRef {
  questId: QuestId;
  key: string;
}

export type QuestStatus = 'initial' | 'active' | 'completed' | 'failed';

export interface StatCondition extends NumericComparison {
  type: 'stat';
  statId: MainStatKey;
}

export interface SkillCondition extends NumericComparison {
  type: 'skill';
  skillId: SkillKey;
}

export interface ItemCondition extends NumericComparison {
  type: 'item';
  itemId: ItemId;
}

/**
 * Число побеждённых врагов указанного типа.
 *
 * Без `baselineFromVar` проверяется общий накопительный счётчик. С ним
 * проверяется разница между текущим счётчиком и значением, сохранённым
 * эффектом `snapshotDefeatedCount`.
 */
export interface DefeatedCondition extends NumericComparison {
  type: 'defeated';
  enemyTypeId: EnemyTypeId;
  baselineFromVar?: QuestVarRef;
}

/**
 * Личное отношение NPC к игроку.
 *
 * Без npcId проверяем текущего собеседника. Если собеседника у действия
 * может не быть, автор должен явно указать, чьё отношение проверить.
 */
export interface AffectionCondition extends NumericComparison {
  type: 'affection';
  npcId?: NpcId;
}

/**
 * Репутация игрока с фракцией.
 *
 * Без `factionId` условие адресует фракцию текущего субъекта: сначала
 * текущего NPC, затем текущего POI. У NPC фракция есть всегда, у POI может
 * отсутствовать. Явный ID всегда имеет приоритет.
 */
export interface ReputationCondition extends NumericComparison {
  type: 'reputation';
  factionId?: FactionId;
}

/** Число состоявшихся встреч с конкретным NPC. */
export interface TimesMetCondition extends NumericComparison {
  type: 'timesMet';
  npcId: NpcId;
}

/** Итоговый уровень `0..9` регионального параметра текущего POI. */
export interface RegionLevelCondition extends NumericComparison {
  type: 'regionLevel';
  param: RegionParameterKey;
}

interface QuestVarConditionBase {
  type: 'questVar';
  questId: QuestId;
  key: string;
}

/**
 * Сравнение квестовой переменной.
 *
 * `equals` и `notEquals` взаимоисключающие. Отсутствующая переменная остаётся
 * обычным `undefined` и не превращается в `false`, поэтому флаги не требуют
 * предварительной инициализации.
 */
export type QuestVarCondition =
  | (QuestVarConditionBase & { equals: QuestVarValue; notEquals?: never })
  | (QuestVarConditionBase & { notEquals: QuestVarValue; equals?: never });

export interface QuestStatusCondition {
  type: 'questStatus';
  questId: QuestId;
  status: QuestStatus;
}

/**
 * Проверки при встрече с мобильной группой. groupAlerted означает, что группа
 * помнит игрока. groupReaction проверяет запомненную реакцию, groupIgnoringPlayer —
 * действует ли ещё договорённость о передышке.
 */
export type GroupCondition =
  | { type: 'groupAlerted'; value: boolean }
  | { type: 'groupReaction'; reaction: GroupReaction }
  | { type: 'groupIgnoringPlayer'; value: boolean };

export function isGroupCondition(condition: ActionCondition): condition is GroupCondition {
  return (
    condition.type === 'groupAlerted' ||
    condition.type === 'groupReaction' ||
    condition.type === 'groupIgnoringPlayer'
  );
}

export type ActionCondition =
  | GroupCondition
  | StatCondition
  | SkillCondition
  | ItemCondition
  | DefeatedCondition
  | AffectionCondition
  | ReputationCondition
  | TimesMetCondition
  | RegionLevelCondition
  | QuestVarCondition
  | QuestStatusCondition;
