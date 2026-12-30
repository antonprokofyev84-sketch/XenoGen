/**
 * Управляет охраной каравана на карте. Нападение на караван вызывает охрану
 * на помощь, а нападение на охранника может заставить караван бежать вместе
 * с остальными сопровождающими. Во время погони следим, не оторвалась ли охрана
 * от движущегося каравана. Сам путь патруля выбирается в groupPatrol.ts.
 */
import { ESCORT_RULES } from '@/data/region.rules';
import { battleKey } from '@/systems/region/battleParticipants';
import { orderBattleAssist } from '@/systems/region/groupContacts';
import { fleeBattle, resetGroupManeuver } from '@/systems/region/groupManeuver';
import type { GroupMovement } from '@/systems/region/groupMovement';
import { patrolRadius } from '@/systems/region/groupPatrol';
import {
  canProtect,
  freeEscorts,
  isEscortDefense,
  withinSupportRadius,
} from '@/systems/region/groupSupport';
import { firstContactTime, regionDistance } from '@/systems/region/movement';
import type {
  RegionBattle,
  RegionGroupGoal,
  RegionPoiSnapshot,
  RegionPoint,
} from '@/types/region.types';

type Pois = RegionPoiSnapshot['pois'];

/** Учитываем только исходный контакт. Вступление охраны в бой каравана тревоги не вызывает. */
function guardAttacked(
  battle: RegionBattle,
  pois: Pois,
  free: Pois,
  time: number,
  heldPoiId?: string,
) {
  for (const [side, poiId] of battle.pair.entries()) {
    if (poiId === battle.initiatorId) continue;
    // В исходном контакте участвуют только две мобильные группы.
    const goal = pois[poiId].group!.longTermGoal;
    if (goal.type !== 'escort') continue;
    goal.returning = true;
    if (goal.escortTargetId === heldPoiId) continue;
    const caravan = free[goal.escortTargetId];
    if (!caravan || regionDistance(caravan.position, battle.position) > ESCORT_RULES.alertRadius)
      continue;
    // Цель сопровождения валидируется как мобильный POI того же региона.
    fleeBattle(caravan.group!, battle.pair[1 - side], battle.position, time);
    recallEscorts(free, goal.escortTargetId, heldPoiId);
  }
}

function recallEscorts(free: Pois, escortTargetId: string, heldPoiId?: string) {
  for (const { goal, awareness } of freeEscorts(free, heldPoiId)) {
    if (goal.escortTargetId !== escortTargetId) continue;
    goal.returning = true;
    if (awareness.maneuver.type !== 'flee') resetGroupManeuver(awareness);
  }
}

/**
 * Ищет бой, в котором атаковали именно сопровождаемую группу. Если караван сам
 * начал одностороннюю погоню и напал, обязательная защита не срабатывает.
 */
export function findEscortDefense(battles: readonly RegionBattle[], goal: RegionGroupGoal) {
  if (goal.type !== 'escort') return;
  const id = goal.escortTargetId;
  for (const battle of battles) {
    if (battle.initiatorId === id) continue;
    const side = battle.pair.indexOf(id);
    if (side === 0 || side === 1) return { battle, side } as const;
  }
}

/**
 * В радиусе сигнала выдаёт приказ даже охранникам другой фракции. Отдельно возвращает
 * тех, кто уже достаточно близко для вступления в бой без дополнительного движения.
 */
export function signalEscorts(snapshot: RegionPoiSnapshot, free: Pois, heldPoiId?: string) {
  const immediate = [];
  for (const { id, goal, awareness, group, poi } of freeEscorts(free, heldPoiId)) {
    if (free[goal.escortTargetId] || !canProtect(group)) continue;
    if (isEscortDefense(awareness.maneuver)) continue;
    const defense = findEscortDefense(snapshot.activeBattles, goal);
    if (!defense) continue;
    const distance = regionDistance(poi.position, defense.battle.position);
    if (distance > ESCORT_RULES.alertRadius + 1e-9) continue;
    orderBattleAssist(snapshot, id, defense.battle, { type: 'escort', side: defense.side });
    if (withinSupportRadius(distance))
      immediate.push({ poiId: id, battleId: battleKey(defense.battle) });
  }
  return immediate;
}

/** Прямые контакты уже заняли группы. Ближняя охрана успевает к залпу в тот же момент. */
export function respondToAttacks(
  snapshot: RegionPoiSnapshot,
  free: Pois,
  started: RegionBattle[],
  time: number,
  heldPoiId?: string,
) {
  for (const battle of started) guardAttacked(battle, snapshot.pois, free, time, heldPoiId);
  return signalEscorts(snapshot, free, heldPoiId);
}

/** Новая погоня возможна только после возвращения в строй. */
export function updateEscortReturns(free: Pois, pois: Pois, heldPoiId?: string) {
  for (const { goal, awareness, poi } of freeEscorts(free, heldPoiId)) {
    const target = pois[goal.escortTargetId];
    const distance = regionDistance(poi.position, target.position);
    if (
      distance >= ESCORT_RULES.maxPursuitDistance - 1e-8 &&
      awareness.maneuver.type === 'pursue'
    ) {
      goal.returning = true;
      resetGroupManeuver(awareness);
    }
    if (
      goal.returning &&
      distance <= patrolRadius(goal) + 1e-8 &&
      target.group?.awareness.maneuver.type !== 'flee'
    ) {
      delete goal.returning;
      delete goal.waypoint;
    }
  }
}

/** На самой границе приказ уже обновлён перед началом участка. */
function nextApproach(offset: RegionPoint, velocity: RegionPoint, radius: number) {
  const time = firstContactTime(offset, velocity, radius);
  return time === 0 ? Infinity : time;
}

/** Граница погони и дистанция завершения возврата движутся вместе с караваном. */
export function nextEscortEvent({ pois: free, paths, heldPoiId }: GroupMovement, pois: Pois) {
  let minutes = Infinity;
  for (const { id, goal, awareness, poi } of freeEscorts(free, heldPoiId)) {
    const { maneuver } = awareness;
    if (isEscortDefense(maneuver)) continue;
    const { escortTargetId } = goal;
    const target = pois[escortTargetId].position;
    const offset = { x: poi.position.x - target.x, y: poi.position.y - target.y };
    const guardVelocity = paths[id].velocity;
    // Участник боя и собеседник игрока стоят на месте. Только бой даёт сигнал тревоги.
    if (!free[escortTargetId]) {
      minutes = Math.min(minutes, nextApproach(offset, guardVelocity, ESCORT_RULES.alertRadius));
    }
    const other = paths[escortTargetId]?.velocity;
    const velocity = other
      ? { x: guardVelocity.x - other.x, y: guardVelocity.y - other.y }
      : guardVelocity;
    switch (maneuver.type) {
      case 'pursue':
        minutes = Math.min(
          minutes,
          firstContactTime(offset, velocity, ESCORT_RULES.maxPursuitDistance, 'leave'),
        );
        break;
      case 'ordinary':
        if (goal.returning)
          minutes = Math.min(minutes, nextApproach(offset, velocity, patrolRadius(goal)));
        break;
    }
  }
  return minutes;
}
