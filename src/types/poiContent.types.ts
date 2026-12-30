import type { TimeOfDayId } from '@/constants';
import type { RegionLevelCondition } from '@/types/condition.types';
import type { DayPassEffect } from '@/types/gameEffect.types';

import type { RemainingDays } from './common.types';
import type {
  ActionId,
  CellId,
  FactionId,
  InterceptorId,
  NpcId,
  PoiId,
  PoiTemplateId,
  SlotId,
} from './ids.types';
import type {
  PoiDiscoveryState,
  PoiMovementDefinition,
  RegionLevels,
  RegionMapEffect,
  RegionPoint,
} from './region.types';

/**
 * Контракт авторских POI.
 *
 * Данные разделены на две связанные структуры:
 *
 * ```text
 * INITIAL_POIS_BY_CELL → где расположен экземпляр, его id и начальное состояние
 * POI_TEMPLATES        → расписание, actions, interceptors, slots, региональные
 *                        правила и дневные эффекты
 * ```
 *
 * Нарратив, Frames и presentation хранятся отдельно от POI templates.
 */

// ============================================================
// Placement
// ============================================================

export interface InitialPoiDetails {
  /** Начальная видимость принадлежит экземпляру; отсутствие означает hidden. */
  discoveryState?: PoiDiscoveryState;

  /** После placement и template берётся скрытность группы или 0 для статичного места. */
  discoveryDifficulty?: number;

  /**
   * Число смен дня до ухода отряда к выходу или удаления статичного места.
   * Положительное целое или `null` без срока. По умолчанию берётся значение template.
   */
  lifetimeDaysLeft?: RemainingDays;

  /** Отсутствие означает значение template, иначе POI не принадлежит фракции. */
  faction?: FactionId;

  /** Отсутствие означает `0`. */
  visitedTimes?: number;

  /** Отсутствие означает `null`. */
  lastTimeVisited?: number | null;

  /** Постоянная блокировка нового входа; отсутствие означает `false`. */
  isEntryDisabled?: true;

  /** Временная блокировка входа в днях; уменьшается в конце дня. */
  entryDisabledDaysLeft?: number;
}

export interface InitialPoi {
  /** ID конкретного экземпляра POI. */
  id: PoiId;

  /** Ключ definition в `POI_TEMPLATES`. */
  templateId: PoiTemplateId;

  /** ID непосредственного родителя: клетки либо другого POI. */
  parentId: CellId | PoiId;

  /** Начальная позиция на карте региона; задаётся только прямым детям клетки с картой. */
  regionPosition?: RegionPoint;

  /** POI, к которому приписан отряд. Задаётся независимо от цели патруля. */
  shelterId?: PoiId;

  /** Варианты наёмной охраны для escort. При создании выбирается одна фракция. */
  mercenaryFactions?: readonly FactionId[];

  details: InitialPoiDetails;
}

/**
 * Initial POI, сгруппированные по корневой клетке.
 * Ключ группы однозначно задаёт `rootCellId`, поэтому в записи он не хранится.
 */
export type InitialPoisByCell = Partial<Record<CellId, readonly InitialPoi[]>>;

// ============================================================
// Schedule
// ============================================================

export type PoiScheduleState = 'open' | 'closed';

/** Если расписание задано, оно явно содержит все шесть time slots. */
export type PoiSchedule = Record<TimeOfDayId, PoiScheduleState>;

// ============================================================
// NPC slots
// ============================================================

export interface NpcSlotDefinition {
  /** Локальный ID slot внутри POI. */
  id: SlotId;

  /** Роль NPC в этом slot; принадлежит slot, а не NPC. */
  role: string;

  /**
   * Immutable пул кандидатов для автоматического заполнения.
   * Пустой массив означает, что без персонального назначения slot не занимается.
   */
  candidateNpcIds: readonly NpcId[];

  /** Вероятность автоматического заполнения `0..1`; отсутствие означает `1`. */
  chance?: number;

  /** Действия NPC именно в этой роли и в этом месте. */
  actionIds?: ActionId[];

  /** Автоматические события входа именно в этот slot. */
  interceptorIds?: InterceptorId[];
}

/** Пустые группы не указываются. Приоритет размещения: work → freeTime → home. */
export interface NpcSlotsByGroup {
  work?: NpcSlotDefinition[];
  freeTime?: NpcSlotDefinition[];
  home?: NpcSlotDefinition[];
}

/**
 * Персональные назначения игрока по паре `poiId + slotId`.
 *
 * Работают по принципу «либо назначенный NPC, либо никто»: назначение не
 * меняет `candidateNpcIds`, при подходящем расписании занимает slot без
 * `chance`, а при недоступности оставляет slot пустым без fallback.
 */
export type RuntimeSlotAssignments = Partial<Record<PoiId, Partial<Record<SlotId, NpcId>>>>;

// ============================================================
// Template
// ============================================================

/** Поля details, которые template может задать как начальные значения. */
export type PoiTemplateDetails = Partial<
  Pick<InitialPoiDetails, 'discoveryDifficulty' | 'lifetimeDaysLeft' | 'faction'>
>;

export type PoiTemplateDefinition = GroupTemplateDefinition | StaticPoiTemplateDefinition;

export interface PoiPopulationDefinition {
  /** Можно опустить у группы, размер которой всегда определяет spawnGroup. */
  headcount?: number;
  /** По умолчанию порог пополнения равен численности при создании POI. */
  maxHeadcount?: number;
  /** Собственная прибавка за ночь при численности ниже порога. */
  nightlyRecovery?: number;
  /** Сколько бойцов база оставляет при пополнении отрядов. */
  minGarrison?: number;
  /** Общий лимит живых отрядов одной базы. */
  maxGroups?: number;
}

export interface GroupTemplateDefinition extends PoiTemplateBase {
  movement: PoiMovementDefinition;
  /** Включает автоматическое наблюдение за мобильными акторами и активными боями. */
  autoDetect?: true;
  archetypeId: string;
  population: PoiPopulationDefinition;
  medallionSize?: never;
  category?: never;
}

export const POI_CATEGORIES = [
  'general',
  'settlement',
  'dwelling',
  'tradingPost',
  'service',
  'facility',
  'resourceSite',
  'explorationSite',
  'outpost',
  'lair',
  'playerBase',
] as const;
export type PoiCategory = (typeof POI_CATEGORIES)[number];

interface StaticPoiTemplateDefinition extends PoiTemplateBase {
  /** Основное игровое назначение места. По умолчанию — general. */
  category?: PoiCategory;
  movement?: never;
  autoDetect?: never;
  archetypeId?: never;
  population?: PoiPopulationDefinition & { headcount: number };
  medallionSize?: 'small' | 'medium' | 'large';
}

export interface PoiDayPassRule {
  /** Все условия проверяются по локальным уровням владельца. */
  conditions?: RegionLevelCondition[];
  chance?: number;
  effects: DayPassEffect[];
}

interface PoiTemplateBase {
  details?: PoiTemplateDetails;
  /** Оформление на карте региона. Видимость эффекта не меняет разведку POI. */
  mapEffect?: RegionMapEffect;

  /** Отсутствие означает, что POI открыт всегда. */
  schedule?: PoiSchedule;

  /** Общие возможности места. */
  actionIds?: ActionId[];

  /** Базовые автоматические события входа в этот POI. */
  interceptorIds?: InterceptorId[];

  npcSlots?: NpcSlotsByGroup;

  /** Целые уровни `0..9`, заменяющие уровень root cell для параметра. */
  regionLevelOverrides?: RegionLevels;

  /** Целые дельты уровня, прибавляемые к уровню root cell. */
  regionLevelModifiers?: RegionLevels;

  onDayPass?: PoiDayPassRule[];
}

export type PoiTemplateMap = Record<PoiTemplateId, PoiTemplateDefinition>;
