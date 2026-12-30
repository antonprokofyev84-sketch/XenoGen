import type { PoiEntryBlockReason } from '@/systems/world/poiEntry';
import type { RemainingDays } from '@/types/common.types';
import type {
  GroupIntent,
  RegionActorProfile,
  RegionGroupSimulation,
} from '@/types/groupReaction.types';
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

/** Восприятие задаёт дальность наблюдения, разведка — силу броска. */
export interface ScoutProfile {
  readonly perception: number;
  readonly scouting: number;
}

export interface RegionEscort {
  escortTargetId: PoiId;
  /** Радиус обхода вокруг текущей позиции цели и дистанция завершения возврата. */
  followDistance: number;
}

export interface RegionRouteStop {
  readonly target:
    | { type: 'point'; position: RegionPoint }
    | { type: 'poi'; poiId: PoiId; position?: RegionPoint };
  /** Ноль означает проход через точку без ожидания. */
  readonly durationMinutes: number;
}

export interface RegionGroupRoute {
  type: 'route';
  /** Текущий визит всегда первый. */
  stops: RegionRouteStop[];
  /** По прибытии группа исчезает с карты. Без финиша повторяет обход по кругу. */
  finish?: RegionMovementTarget;
  /** Первое прибытие на текущую стоянку в игровых миллисекундах. */
  arrivedAt?: number;
}

export type RegionGroupGoal =
  | RegionGroupRoute
  | { type: 'stationary' }
  | { type: 'wander'; waypoint?: RegionPoint }
  | (RegionEscort & {
      type: 'escort';
      returning?: true;
      waypoint?: RegionPoint;
    })
  | { type: 'patrol'; anchor: RegionMovementTarget; radius: number; waypoint?: RegionPoint };

export type PoiMovementDefinition =
  | { behavior: 'stationary' | 'wander' }
  | { behavior: 'tradeRoute'; stopCandidates: readonly PoiId[] }
  | { behavior: 'route'; stops: readonly RegionRouteStop[]; finish?: RegionMovementTarget }
  | (RegionEscort & { behavior: 'escort' })
  | { behavior: 'patrol'; anchor: RegionMovementTarget | { type: 'source' }; radius: number };

export const REGION_MAP_EFFECT_TYPES = ['smoke'] as const;
export const REGION_MAP_EFFECT_VISIBILITIES = ['always', 'revealed'] as const;

/** Видимость эффекта не меняет степень обнаружения его источника. */
export type RegionMapEffect = Readonly<{
  type: (typeof REGION_MAP_EFFECT_TYPES)[number];
  visibility: (typeof REGION_MAP_EFFECT_VISIBILITIES)[number];
}>;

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

interface RegionPoiBase {
  templateId: PoiTemplateId;
  position: RegionPoint;
  discoveryState: PoiDiscoveryState;
  discoveryDifficulty: number;
  lifetimeDaysLeft: RemainingDays;
  /** Доступность входа на активной карте до следующего мирового тика. */
  entryBlock?: PoiEntryBlockReason;
}

export type MobileRegionPoi = RegionPoiBase & MobilePoiData<RegionGroupSimulation>;
export type RegionPoi = MobileRegionPoi | (RegionPoiBase & StaticPoiData);

export type RegionCamp = { type: 'idle' } | { type: 'rest' | 'sleep'; until: number };
/** Путь и лагерь исключают друг друга. Без приказа партия стоит на месте. */
export type RegionPartyActivity = RegionMovementTarget | RegionCamp | null;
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
  /** До какого момента мирового времени (мс) рассчитан регион. Отсюда продолжится фоновый расчёт. */
  lastSimulatedTime: number;
  /** Начало непрерывного отсутствия. Промежуточные расчёты не продлевают точную фазу. */
  backgroundSince?: number;
}

export type RegionRuntimeMap = Partial<Record<CellId, RegionRuntime>>;

/** Пара упорядочена по ID. При взаимной погоне нет единственного инициатора. */
export interface RegionBattleContact {
  readonly pair: readonly [PoiId, PoiId];
  readonly initiatorId: PoiId | null;
}

/** Текущая численность принадлежит группе, начальная нужна для учёта потерь. */
export interface RegionBattleParticipant {
  readonly poiId: PoiId;
  readonly initialHeadcount: number;
}

/** Место в очереди живых бойцов. Ранение измеряется в единицах силы. */
export interface RegionBattleFighter {
  readonly poiId: PoiId;
  damageTaken: number;
}

export type RegionBattleSide = RegionBattleParticipant[];

export interface RegionBattleLosses {
  readonly lost: number;
  readonly techLevel: number;
  readonly prosperity: number;
  readonly threat: number;
}

/** Решение добровольца относится ко всему бою, независимо от его видимости для игрока. */
export interface VolunteerOrder {
  readonly type: 'volunteer';
  readonly side: 0 | 1;
  /** Намерения к живым участникам, включая нейтральные. При смене состава сохраняются решения об оставшихся. */
  intents: Readonly<Record<PoiId, GroupIntent>>;
  /** Шанс приказа на момент выбора стороны, в процентах без округления. */
  readonly pStart: number;
}

export type BattleOrder = VolunteerOrder | { type: 'escort'; side: 0 | 1 };

/** Исходная пара сохраняется независимо от прибытия и потерь участников. */
export interface RegionBattle extends RegionBattleContact {
  readonly position: RegionPoint;
  /** Отряды, для которых попытка добровольного вступления уже исключена. */
  readonly consideredBy: Partial<Record<PoiId, true>>;
  discoveryState: PoiDiscoveryState;
  /** Индексы сторон заданы исходной парой и сохраняются после гибели её участников. */
  readonly sides: readonly [RegionBattleSide, RegionBattleSide];
  /** До первого залпа состав ещё набирается. После него порядок и урон сохраняются. */
  queues: [RegionBattleFighter[], RegionBattleFighter[]] | null;
  /** Потери выбывших отрядов для итогового места битвы. */
  readonly departed: RegionBattleLosses[];
  readonly advantage: 0 | 1 | null;
  /** Время контакта в мс. До первого общего залпа должен пройти хотя бы полный интервал. */
  readonly startedAt: number;
}

/** Общий снимок для активной карты и пересчёта за отсутствие. */
export interface RegionPoiSnapshot {
  cellId: CellId;
  /** Уничтоженные группы с последней передачи в мир. Ушедшие с карты обрабатываются первыми. */
  defeatedPoiIds: PoiId[];
  departedPoiIds: PoiId[];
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
  partyPosition: RegionPoint;
  partyActivity: RegionPartyActivity;
  scout: ScoutProfile;
  members: RegionPartyMember[];
}

export type RegionDestinationScreen = 'characterDetails' | 'strategicMap';

export interface RegionInterceptCommand {
  type: 'intercept';
  poiIds: readonly PoiId[];
  /** Совпавшую с контактом разведку проводит мир после проверки нападающего. */
  scoutDue: boolean;
}

/** Конкретный въезд на карте назначения выбирает дорога или сюжетный переход. */
export interface RegionEntryCommand {
  type: 'enterRegion';
  cellId: CellId;
  entry: RegionPoint;
}

export type RegionWorldCommand =
  | { type: 'screen'; screen: RegionDestinationScreen }
  | RegionInterceptCommand
  | RegionEntryCommand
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
