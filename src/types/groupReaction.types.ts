import type { FactionId, ReactionProfileId } from '@/types/ids.types';
import type {
  PoiPopulation,
  RegionGroupGoal,
  RegionPoint,
  ScoutProfile,
} from '@/types/region.types';

export const GROUP_REACTIONS = ['aggressive', 'neutral', 'cowardly'] as const;
export type GroupReaction = (typeof GROUP_REACTIONS)[number];

export const TARGET_PRIORITY_AXES = ['advantage', 'prosperity', 'hostility'] as const;
export type TargetPriorityWeights = Record<(typeof TARGET_PRIORITY_AXES)[number], number>;

/** Зарезервированный ID отряда игрока в памяти наблюдателей, не ID его фракции. */
export const PLAYER_REGION_ACTOR_ID = '$player';

export interface RegionActorProfile {
  faction: FactionId;
  power: number;
  prosperity: number;
}

/** Производное представление: позиция принадлежит партии или POI симуляции. */
export interface RegionActor extends RegionActorProfile {
  id: string;
  escortTargetId?: string;
  position: RegionPoint;
  discoveryDifficulty: number;
}

/** Проценты; нейтральная вероятность равна 100 − aggression − flee. */
export interface ReactionChance {
  aggression: number;
  flee: number;
}

export interface ReactionProfileRow {
  reputation: number;
  chances: readonly ReactionChance[];
}

export interface ReactionProfileDefinition {
  /** Общая ось log2(observerPower / targetPower) для всех строк. */
  powerLogPoints: readonly number[];
  rows: readonly ReactionProfileRow[];
}

export type ReactionProfileMap = Readonly<Record<ReactionProfileId, ReactionProfileDefinition>>;

export interface GroupAlert {
  /** Оценка параметров цели на последнем успешном наблюдении. */
  priorityScore: number;
  until: number;
  lastSeenAt: number;
  lastKnownPosition: RegionPoint;
  reaction: GroupReaction;
  /** Только для записи игрока: до этого срока группа не наблюдает и не атакует его. */
  ignoreUntil?: number;
}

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
      side: 0 | 1;
      waypoint: RegionPoint;
      radius: number;
      escortTargetId?: string;
    }
  | { type: 'pursue'; targetId: string; task: 'moveToLastKnown' }
  | { type: 'pursue'; targetId: string; task: 'searchArea'; until: number; waypoint?: RegionPoint }
  | GroupFleeManeuver;

export interface GroupAwareness {
  observations: Record<string, GroupAlert>;
  maneuver: GroupManeuver;
}

/** Сила и скорость вычисляются по рабочей копии численности отряда. */
export interface RegionGroupSimulation extends PoiPopulation {
  faction: FactionId;
  fighterPower: number;
  baseWalkSpeed: number;
  stamina: number;
  maxStamina: number;
  /** Нормализованные веса фракции и архетипа либо полного override template. */
  priorityWeights: TargetPriorityWeights;
  longTermGoal: RegionGroupGoal;
  detection?: ScoutProfile;
  assistance: number;
  /** Для отношений и взаимопомощи наёмник выступает на стороне нанимателя. */
  readonly employerFactionId?: FactionId;
  profile: ReactionProfileDefinition;
  /** Репутация фракции наблюдателя у игрока; для NPC-целей используется матрица фракций. */
  reputation: number;
  awareness: GroupAwareness;
}
