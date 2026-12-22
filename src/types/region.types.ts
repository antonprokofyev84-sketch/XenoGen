import type { PoiEntryBlockReason } from '@/systems/world/poiEntry';
import type { RemainingDays } from '@/types/common.types';
import type { RegionActorProfile, RegionGroupSimulation } from '@/types/groupReaction.types';
import type { CellId, PoiId, PoiTemplateId } from '@/types/ids.types';

/**
 * Данные региональных карт и региональные параметры мира.
 *
 * Клетка хранит raw-значения `0..999`, которые могут быть дробными.
 * Игровые системы работают с производными целыми уровнями `0..9`.
 * Единственное место, где одно превращается в другое, — канонический
 * resolver уровней POI.
 */

/** Несжатые координаты региона; начало находится в левом верхнем углу. */
export interface RegionPoint {
  x: number;
  y: number;
}

/** Размер несжатой карты в одинаковых логических единицах по обеим осям. */
export interface RegionSize {
  width: number;
  height: number;
}

/** Immutable-определение карты; CellId задаётся ключом реестра. */
export interface RegionMapDefinition {
  size: RegionSize;
  /** URL фона, подключённого статическим import через Vite. */
  background: string;
  startPosition: RegionPoint;
  /** Въезды на дорогах у края карты. Один и тот же проход работает в обе стороны. */
  exits?: readonly RegionPoint[];
}

/** Клетки без региональной карты могут отсутствовать в реестре. */
export type RegionMapDefinitionMap = Readonly<Partial<Record<CellId, RegionMapDefinition>>>;

export type RegionMovementTarget =
  | { type: 'point'; position: RegionPoint }
  | { type: 'poi'; poiId: PoiId };

export const POI_DISCOVERY_STATES = ['hidden', 'unknown', 'revealed'] as const;
export type PoiDiscoveryState = (typeof POI_DISCOVERY_STATES)[number];

/** Профиль игрока или NPC с радиусами, рассчитанными из силы разведки. */
export interface ScoutProfile {
  readonly strength: number;
  readonly innerRadius: number;
  readonly outerRadius: number;
}

/** Якорь патруля внутри той же карты. */
export type RegionPatrolAnchor =
  | { type: 'point'; position: RegionPoint }
  | { type: 'poi'; poiId: PoiId };

export interface RegionEscort {
  targetPoiId: PoiId;
  /** Радиус обхода вокруг текущей позиции цели и дистанция завершения возврата. */
  followDistance: number;
}

/** После последней остановки группа уходит с карты. Пустой маршрут ведёт сразу к выходу. */
export interface RegionGroupRoute {
  type: 'route';
  /** Оставшиеся визиты в порядке рейса. Позиция стоянки выбирается на подходе. */
  stops: { poiId: PoiId; minutesLeft: number; position?: RegionPoint }[];
  exit: RegionPoint;
  waypoint?: RegionPoint;
}

export type RegionGroupGoal =
  | RegionGroupRoute
  | { type: 'stationary'; waypoint?: never }
  | { type: 'wander'; waypoint?: RegionPoint }
  | (RegionEscort & {
      type: 'escort';
      returning?: true;
      waypoint?: RegionPoint;
    })
  | { type: 'patrol'; anchor: RegionPatrolAnchor; radius: number; waypoint?: RegionPoint };

export type PoiMovementDefinition =
  | { behavior: 'stationary' | 'wander' }
  | { behavior: 'route'; stops: readonly PoiId[] }
  | (RegionEscort & { behavior: 'escort' })
  | { behavior: 'patrol'; anchor: RegionPatrolAnchor | { type: 'source' }; radius: number };

export type RegionMapEffect = Readonly<{ type: 'smoke'; visibility: 'always' | 'revealed' }>;

export interface PoiPopulation {
  headcount: number;
  /** Порог пополнения фиксируется при создании и сохраняется после потерь. */
  readonly maxHeadcount: number;
}

/** У группы при создании фиксируются все уровни, у статичного места — только заданные. */
export interface MobilePoiData<Group> {
  group: Group;
  regionLevelOverrides: ResolvedRegionLevels;
}

export interface StaticPoiData {
  group?: undefined;
  regionLevelOverrides?: RegionLevels;
}

export type RegionPoi = (MobilePoiData<RegionGroupSimulation> | StaticPoiData) & {
  templateId: PoiTemplateId;
  position: RegionPoint;
  discoveryState: PoiDiscoveryState;
  discoveryDifficulty: number;
  lifetimeDaysLeft: RemainingDays;
  /** Время события, создавшего место в симуляции. */
  createdAt?: number;
  mapEffect?: RegionMapEffect;
  /** Доступность входа на активной карте до следующего мирового тика. */
  entryBlock?: PoiEntryBlockReason;
};

export type RegionCamp = { type: 'idle' } | { type: 'rest' | 'sleep'; until: number };
export type RegionTravelMode = 'normal' | 'stealth';

export interface RegionPartyMember {
  id: string;
  name: string;
  stamina: number;
  maxStamina: number;
}

/** Последнее зафиксированное состояние региона; позиции POI хранятся у самих POI. */
export interface RegionRuntime {
  /** Следующий номер для ID создаваемого в регионе POI. Удалённые номера не переиспользуются. */
  nextDynamicPoiSequence: number;
  activeBattles: RegionBattle[];
  travelMode: RegionTravelMode;
  partyPosition: RegionPoint;
  movementTarget: RegionMovementTarget | null;
  /** До какого момента мирового времени (мс) рассчитан регион. Отсюда продолжится фоновый расчёт. */
  lastSimulatedTime: number;
  /** Начало непрерывного отсутствия. Промежуточные расчёты не продлевают точную фазу. */
  backgroundSince?: number;
  camp: RegionCamp | null;
}

export type RegionRuntimeMap = Partial<Record<CellId, RegionRuntime>>;

/** Пара упорядочена по ID. При взаимной погоне нет единственного инициатора. */
export interface RegionBattleContact {
  readonly pair: readonly [PoiId, PoiId];
  readonly initiatorId: PoiId | null;
}

/** Текущая численность принадлежит группе, урон действует только в этом бою. */
export interface RegionBattleParticipant {
  readonly poiId: PoiId;
  readonly initialHeadcount: number;
  /** Сумма вкладов попаданий в единицах силы одного бойца цели. */
  damageTaken: number;
}

export type RegionBattleSide = RegionBattleParticipant[];

export interface RegionBattleLosses {
  readonly poiId: PoiId;
  readonly lost: number;
  readonly regionLevels: ResolvedRegionLevels;
}

export type BattleDecision = 'assist' | 'ignore' | 'flee';

/** Исходная пара сохраняется независимо от прибытия и потерь участников. */
export interface RegionBattle extends RegionBattleContact {
  readonly id: string;
  readonly position: RegionPoint;
  /** Сторона защиты сохраняется даже после гибели инициатора. */
  readonly defendingSide: 0 | 1 | null;
  /** Одна реакция наблюдателя на всё время жизни боя. */
  readonly decisions: Record<PoiId, BattleDecision>;
  discoveryState: PoiDiscoveryState;
  /** Индексы сторон заданы исходной парой и не зависят от очерёдности залпов. */
  readonly sides: readonly [RegionBattleSide, RegionBattleSide];
  /** Потери выбывших отрядов для итогового места битвы. */
  readonly departed: RegionBattleLosses[];
  readonly advantage: 0 | 1 | null;
  /** Абсолютное игровое время следующего тика в миллисекундах. */
  nextTickAt: number;
}

/** Гибель отрядов за один тик до однократной передачи в мир. */
export interface RegionGroupBattle {
  time: number;
  /** До победы пуст. При победе перечисляет всех выживших. */
  winnerIds: PoiId[];
  /** Только отряды, уничтоженные на этом тике, с обеих сторон. */
  loserIds: PoiId[];
  position: RegionPoint;
}

/** Общий снимок для активной карты и пересчёта за отсутствие. */
export interface RegionPoiSnapshot {
  cellId: CellId;
  /** Мир удалит покинувшие карту группы при ближайшей синхронизации. */
  departedPoiIds?: PoiId[];
  nextDynamicPoiSequence: number;
  currentTime: number;
  size: RegionSize;
  activeBattles: RegionBattle[];
  pois: Record<PoiId, RegionPoi>;
}

/** Собственные копии данных активной симуляции; не содержит ссылок на store или DOM. */
export interface RegionSimulation extends RegionPoiSnapshot {
  travelMode: RegionTravelMode;
  /** База с учётом идущего состава, в единицах карты за игровую минуту. */
  partyBaseSpeed: number;
  playerProfile: RegionActorProfile;
  groupBattles: RegionGroupBattle[];
  partyPosition: RegionPoint;
  movementTarget: RegionMovementTarget | null;
  scout: ScoutProfile;
  members: RegionPartyMember[];
  camp: RegionCamp | null;
}

export type RegionDestinationScreen = 'characterDetails' | 'strategicMap';

export interface RegionInterceptCommand {
  type: 'intercept';
  poiIds: readonly PoiId[];
  /** Совпавшую с контактом разведку проводит мир после проверки нападающего. */
  scoutDue: boolean;
}

export type RegionWorldCommand =
  | { type: 'screen'; screen: RegionDestinationScreen }
  | RegionInterceptCommand
  | { type: 'enterPoi'; poiId: string };

export type RegionPauseReason =
  | { type: 'arrived'; target: RegionMovementTarget }
  | { type: 'targetLost' }
  | { type: 'restCompleted' }
  | { type: 'groupDiscovered' };

export type RegionParameterKey = 'prosperity' | 'techLevel' | 'contamination' | 'threat';

/** Полный набор raw-значений клетки; числа `0..999`, допускаются дробные. */
export type RegionParameters = Record<RegionParameterKey, number>;

/** Частичный набор целых уровней либо целых дельт уровня. */
export type RegionLevels = Partial<Record<RegionParameterKey, number>>;

/** Разрешённые конечные уровни POI: всегда целые `0..9` для каждого параметра. */
export type ResolvedRegionLevels = Record<RegionParameterKey, number>;

export const REGION_PARAMETER_KEYS: readonly RegionParameterKey[] = [
  'prosperity',
  'techLevel',
  'contamination',
  'threat',
];

/** Нижняя и верхняя границы raw-значения клетки. */
export const REGION_RAW_MIN = 0;
export const REGION_RAW_MAX = 999;

/** Нижняя и верхняя границы производного уровня. */
export const REGION_LEVEL_MIN = 0;
export const REGION_LEVEL_MAX = 9;

/**
 * Изменение raw-значения корневой клетки POI на целую или дробную `delta`.
 * `min` и `max` проверяются включительно до изменения.
 */
export interface ChangeRegionParameterEffect {
  type: 'changeRegionParameter';
  cellParam: RegionParameterKey;
  delta: number;

  /** Для Action и Interceptor. У onDayPass шанс принадлежит правилу. */
  chance?: number;
  min?: number;
  max?: number;
}
