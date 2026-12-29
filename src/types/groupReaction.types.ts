import type { FactionId, PoiId } from '@/types/ids.types';
import type { BattleOrder, RegionGroupGoal, RegionPoint, ScoutProfile } from '@/types/region.types';

export const GROUP_REACTIONS = ['aggressive', 'neutral', 'cowardly'] as const;
export type GroupReaction = (typeof GROUP_REACTIONS)[number];

export type GroupIntent = 'hostile' | 'neutral' | 'sympathetic';

/** Шанс действия в процентах. Каждая заданная граница добавляет линейный спад. */
export interface ReactionWindow {
  readonly max: number;
  readonly from?: number;
  readonly to?: number;
  readonly slope?: number;
}

export interface HelpWindow extends ReactionWindow {
  /** Минимальный прирост шанса победы в процентных пунктах, включая границу. */
  readonly minDelta?: number;
}

export interface ReactionWindows {
  readonly attack?: ReactionWindow;
  readonly avoid?: ReactionWindow;
  readonly help?: HelpWindow;
}

export const TARGET_PRIORITY_AXES = ['advantage', 'prosperity', 'hostility'] as const;
export type TargetPriorityWeights = Record<(typeof TARGET_PRIORITY_AXES)[number], number>;

/** Зарезервированный ID отряда игрока в памяти наблюдателей, не ID его фракции. */
export const PLAYER_REGION_ACTOR_ID = '$player';

/** Живые бойцы одного отряда для оценки исхода встречи или боя. */
export interface GroupComposition {
  headcount: number;
  fighterPower: number;
}

export interface RegionActorProfile extends GroupComposition {
  faction: FactionId;
  prosperity: number;
}

/** Производное представление: позиция принадлежит партии или POI симуляции. */
export interface RegionActor extends RegionActorProfile {
  id: string;
  escortTargetId?: PoiId;
  position: RegionPoint;
  discoveryDifficulty: number;
}

export type EncounterDecision = {
  /** У явного приказа сцены может не быть исходного намерения. */
  intent: GroupIntent | null;
  /** Заметили погоню NPC, уходим до безопасной дистанции или выполняем приказ сцены. */
  threat?: 'pursuit' | 'proximity' | 'scripted';
} & (
  | { readonly action: 'attack' | 'avoid'; readonly chaseResponse?: never }
  | {
      readonly action: 'neutral';
      /** Первый ответ на погоню сохраняется до конца контакта. */
      chaseResponse?: 'stay' | 'flee';
    }
);

export type EncounterAction = EncounterDecision['action'];

export type GroupAlert = EncounterDecision & {
  /** Оценка параметров цели на последнем успешном наблюдении. */
  priorityScore: number;
  until: number;
  lastSeenAt: number;
  lastKnownPosition: RegionPoint;
  /** Последний известный состав. Вне видимости потери противника не учитываем. */
  lastKnownComposition: GroupComposition;
  /** До следующего обнаружения используем только последнюю известную точку игрока. */
  lostSight?: true;
  /** Только для записи игрока: до этого срока группа не наблюдает и не атакует его. */
  ignoreUntil?: number;
};

export type GroupFleeManeuver = {
  type: 'flee';
  direction?: RegionPoint;
  /** Движение вдоль выбранного края использует тот же курс до выхода вглубь. */
  followingEdge?: true;
} & (
  | { task: 'evade'; waypoint?: RegionPoint }
  | { task: 'withdraw'; waypoint: RegionPoint; until: number }
);

export type GroupManeuver =
  | { type: 'ordinary' }
  | {
      type: 'assist';
      battleId: string;
      order: BattleOrder;
    }
  | { type: 'pursue'; targetId: string; task: 'moveToLastKnown' }
  | { type: 'pursue'; targetId: string; task: 'searchArea'; until: number; waypoint?: RegionPoint }
  | { type: 'waitForBattle'; targetId: string; waypoint?: RegionPoint }
  | GroupFleeManeuver;

export interface GroupAwareness {
  observations: Record<string, GroupAlert>;
  /** По сигналу охраны известен центр боя, даже если караван не видел нападающего. */
  battleAlarms?: Record<string, { position: RegionPoint; until: number }>;
  maneuver: GroupManeuver;
  /** До смены цели или препятствий сохраняем первый поворот либо прямой путь. */
  detour?: { destination: RegionPoint; waypoint?: RegionPoint };
}

/** Сила и скорость вычисляются по рабочей копии численности отряда. */
export interface RegionGroupSimulation extends GroupComposition {
  faction: FactionId;
  baseWalkSpeed: number;
  stamina: number;
  maxStamina: number;
  /** Нормализованное произведение targetMotivation фракции и priorityBias архетипа. */
  priorityWeights: TargetPriorityWeights;
  longTermGoal: RegionGroupGoal;
  scout?: ScoutProfile;
  /** Для отношений и взаимопомощи наёмник выступает на стороне нанимателя. */
  readonly employerFactionId?: FactionId;
  /** Отряд использует правила своей фракции даже при работе по найму. */
  groupReactionRules: ReactionWindows;
  /** Репутация фракции наблюдателя у игрока; для NPC-целей используется матрица фракций. */
  reputation: number;
  awareness: GroupAwareness;
}
