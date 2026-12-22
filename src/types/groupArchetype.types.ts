import type { TargetPriorityWeights } from '@/types/groupReaction.types';

export interface GroupStatRange {
  min: number;
  max: number;
}

export interface GroupArchetypeProfile {
  priorityBias: TargetPriorityWeights;
  scouting: GroupStatRange;
  stealth: GroupStatRange;
  maxStamina: GroupStatRange;
  walkSpeed: number;
}

export type GroupArchetypeMap = Readonly<Record<string, GroupArchetypeProfile>>;

export interface GroupCharacteristics {
  fighterPower: number;
  scouting: number;
  stealth: number;
  maxStamina: number;
  baseWalkSpeed: number;
}

export interface PlayerRegionTestSettings {
  playerPower: number;
  playerProsperity?: number;
}

export interface PlayerRegionTestInput {
  playerPower?: number;
  playerProsperity?: number | null;
}
