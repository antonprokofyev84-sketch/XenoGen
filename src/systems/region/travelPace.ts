/**
 * Выбирает темп движения на карте. У NPC он зависит от задачи и остатка выносливости,
 * у партии игрока — от выбранного режима передвижения. groupStamina.ts использует
 * те же пороги для расчёта минуты, в которую придётся сменить темп.
 */
import { NPC_PURSUIT_STAMINA_FLOOR, PLAYER_TRAVEL_MODES } from '@/data/region.rules';
import type { RegionGroupSimulation } from '@/types/groupReaction.types';
import type { RegionSimulation } from '@/types/region.types';

export type NpcPace = 'run' | 'normal' | 'slow' | 'rest';

function runsWithReserve({ awareness: { maneuver }, longTermGoal }: RegionGroupSimulation) {
  return (
    maneuver.type === 'assist' ||
    (maneuver.type === 'ordinary' && longTermGoal.type === 'escort' && longTermGoal.returning) ||
    (maneuver.type === 'pursue' && maneuver.task === 'moveToLastKnown')
  );
}

/**
 * При погоне, помощи и возврате в строй оставляем резерв. Спасаясь от угрозы,
 * отряд может потратить его до конца.
 */
export function npcRunFloor(group: RegionGroupSimulation): number {
  if (runsWithReserve(group)) return group.maxStamina * NPC_PURSUIT_STAMINA_FLOOR;
  return 0;
}

/** normal не восстанавливает запас: достижение порога само по себе не запускает бег снова. */
export function npcPace(group: RegionGroupSimulation): Exclude<NpcPace, 'rest'> {
  const { maneuver } = group.awareness;
  if (maneuver.type === 'flee' && maneuver.task === 'withdraw') return 'normal';
  if (maneuver.type === 'flee' || runsWithReserve(group))
    return group.stamina > npcRunFloor(group) ? 'run' : 'normal';
  return group.stamina < group.maxStamina ? 'slow' : 'normal';
}

export function playerTravelSpeed(simulation: RegionSimulation): number {
  return simulation.partyBaseSpeed * PLAYER_TRAVEL_MODES[simulation.travelMode].speed;
}
