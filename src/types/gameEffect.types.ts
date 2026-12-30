import type { QuestVarValue } from './condition.types';
import type { GroupReaction } from './groupReaction.types';
import type { EnemyTypeId, ItemId, PoiId, PoiTemplateId, QuestId, QuestStageId } from './ids.types';
import type { ChangeRegionParameterEffect } from './region.types';

/** Цель эффектов, адресующих POI: конкретный экземпляр либо текущий. */
export const CURRENT_POI_TARGET = '$currentPoi';

export type PoiEffectTarget = PoiId | typeof CURRENT_POI_TARGET;

// ============================================================
// Quest effects
// ============================================================

export interface SetQuestStageEffect {
  type: 'setQuestStage';
  questId: QuestId;
  stageId: QuestStageId;
}

export interface SetQuestVarEffect {
  type: 'setQuestVar';
  questId: QuestId;
  key: string;
  value: QuestVarValue;
}

/** Сохраняет текущее число побед над типом врага как baseline квестовой переменной. */
export interface SnapshotDefeatedCountEffect {
  type: 'snapshotDefeatedCount';
  questId: QuestId;
  key: string;
  enemyTypeId: EnemyTypeId;
}

export interface SetQuestJournalVisibilityEffect {
  type: 'setQuestJournalVisibility';
  questId: QuestId;
  isVisible: boolean;
}

export interface CompleteQuestEffect {
  type: 'completeQuest';
  questId: QuestId;
}

export interface FailQuestEffect {
  type: 'failQuest';
  questId: QuestId;
}

export type QuestEffect =
  | SetQuestStageEffect
  | SetQuestVarEffect
  | SnapshotDefeatedCountEffect
  | SetQuestJournalVisibilityEffect
  | CompleteQuestEffect
  | FailQuestEffect;

/** Lifecycle-эффекты: в одном блоке `effects` допустим максимум один на квест. */
export type QuestLifecycleEffect = SetQuestStageEffect | CompleteQuestEffect | FailQuestEffect;

const QUEST_LIFECYCLE_EFFECT_TYPES: readonly QuestLifecycleEffect['type'][] = [
  'setQuestStage',
  'completeQuest',
  'failQuest',
];

export function isQuestLifecycleEffect(effect: Effect): effect is QuestLifecycleEffect {
  return (QUEST_LIFECYCLE_EFFECT_TYPES as readonly string[]).includes(effect.type);
}

// ============================================================
// POI
// ============================================================

/**
 * Рекурсивно помечает текущий POI и всех его потомков на удаление.
 * Физическое удаление выполняется одним общим проходом в конце дня.
 */
export interface MarkCurrentPoiForRemovalEffect {
  type: 'markCurrentPoiForRemoval';
}

/** Временная блокировка входа: устанавливает `entryDisabledDaysLeft`. */
export interface DisablePoiEntryForDaysEffect {
  type: 'disablePoiEntryForDays';
  poiId: PoiEffectTarget;
  /** Положительное целое. `1` означает блокировку до ближайшего конца дня. */
  days: number;
}

/** Постоянная блокировка входа: устанавливает либо снимает `isEntryDisabled`. */
export interface SetPoiEntryDisabledEffect {
  type: 'setPoiEntryDisabled';
  poiId: PoiEffectTarget;
  isDisabled: boolean;
}

export type PoiEntryEffect = DisablePoiEntryForDaysEffect | SetPoiEntryDisabledEffect;
export type PoiEffect = MarkCurrentPoiForRemovalEffect | PoiEntryEffect;

// ============================================================
// NPC and party
// ============================================================

/**
 * Изменение дневного tension текущего NPC.
 *
 * Требует slot/NPC-контекст: у POI собственного tension нет.
 * Достижение порога планирует system `forceExit`.
 */
export interface ModifyTensionEffect {
  type: 'modifyTension';
  delta: number;
}

export type NpcEffect = ModifyTensionEffect;

/**
 * Изменение партийного пула stamina.
 *
 * Это единственный способ восстановить stamina действием: `cost.time` сам по
 * себе её не восстанавливает. Личная stamina протагониста расходуется через
 * `cost.stamina` и с партийным пулом не смешивается.
 */
export interface ModifyPartyStaminaEffect {
  type: 'modifyPartyStamina';
  delta: number;
}

export type PartyEffect = ModifyPartyStaminaEffect;

// ============================================================
// Protagonist inventory rewards
// ============================================================

export interface AddMoneyEffect {
  type: 'addMoney';
  amount: number;
}

export interface AddItemEffect {
  type: 'addItem';
  itemId: ItemId;
  count: number;
}

export interface RemoveItemEffect {
  type: 'removeItem';
  itemId: ItemId;
  count: number;
}

// ============================================================
// Inventory, region and group encounters
// ============================================================

export type InventoryEffect = AddMoneyEffect | AddItemEffect | RemoveItemEffect;
export type RegionEffect = ChangeRegionParameterEffect;

export type GroupEffect =
  | { type: 'noticePlayer' }
  | { type: 'startGroupBattle' }
  | { type: 'groupReprieve' }
  | { type: 'leaveRegion' }
  | {
      type: 'setGroupReaction';
      poiId: typeof CURRENT_POI_TARGET;
      reaction: GroupReaction;
      memoryMinutes?: number;
    };

/** Action и Interceptor исполняются в контексте открываемой сцены. */
export type Effect =
  | QuestEffect
  | InventoryEffect
  | PartyEffect
  | NpcEffect
  | PoiEffect
  | RegionEffect
  | GroupEffect;

/** У таймера нет текущей сцены. Для блокировки входа нужен явный ID места. */
export type QuestTimerEffect = QuestEffect | InventoryEffect | PartyEffect | PoiEntryEffect;

export interface SpawnGroupEffect {
  type: 'spawnGroup';
  templateId: PoiTemplateId;
  headcount: { min: number; max: number };
}

/** У дневного правила есть владелец POI. Шанс задаётся один раз на весь блок. */
export type DayPassEffect = (RegionEffect | SpawnGroupEffect) & { chance?: never };

export function isGroupEffect(effect: Effect): effect is GroupEffect {
  return (
    effect.type === 'noticePlayer' ||
    effect.type === 'startGroupBattle' ||
    effect.type === 'groupReprieve' ||
    effect.type === 'leaveRegion' ||
    effect.type === 'setGroupReaction'
  );
}

export function isQuestEffect(effect: Effect): effect is QuestEffect {
  return (
    isQuestLifecycleEffect(effect) ||
    effect.type === 'setQuestVar' ||
    effect.type === 'snapshotDefeatedCount' ||
    effect.type === 'setQuestJournalVisibility'
  );
}
