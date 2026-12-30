/**
 * Решает, что делает свободный отряд, заметив сражение NPC. Во время разведки
 * groupAwareness.ts вызывает observeBattles. Охрана обязана защищать свой караван.
 * Для каждого замеченного боя выбираем сторону и проверяем готовность вмешаться.
 * Из успешных решений оставляем ближайший бой.
 * Принятый приказ ведёт к месту боя через orderBattleAssist из groupContacts.ts.
 */
import { REGION_BATTLE_RULES } from '@/data/region.rules';
import { rollVolunteerOrder } from '@/systems/region/battleVolunteers';
import { orderBattleAssist } from '@/systems/region/groupContacts';
import { findEscortDefense } from '@/systems/region/groupEscort';
import { canProtect, isEscortDefense } from '@/systems/region/groupSupport';
import { regionDistance } from '@/systems/region/movement';
import { rollDetection } from '@/systems/region/scouting';
import type { RegionActor, RegionGroupSimulation } from '@/types/groupReaction.types';
import type { RegionBattle, RegionPoiSnapshot, VolunteerOrder } from '@/types/region.types';

function canVolunteer({ awareness, longTermGoal }: RegionGroupSimulation) {
  if (longTermGoal.type === 'escort' && longTermGoal.returning) return false;
  return awareness.maneuver.type === 'ordinary' || awareness.maneuver.type === 'pursue';
}

/** Успешная разведка расходует попытку даже для неподходящего или более дальнего боя. */
function detectBattles(
  battles: readonly RegionBattle[],
  actor: RegionActor,
  group: RegionGroupSimulation,
  duty?: RegionBattle,
) {
  const volunteer = canVolunteer(group);
  const seen = [];
  for (const battle of battles) {
    // Ожидающий преследователь не может стать добровольцем, но может обнаружить нападение на свой караван.
    if (battle !== duty && (!volunteer || battle.consideredBy[actor.id])) continue;
    const distance = regionDistance(actor.position, battle.position);
    // Плановый поиск вызывается только для наблюдателей с scout.
    const roll = rollDetection(group.scout!, distance);
    if (roll === undefined || roll < REGION_BATTLE_RULES.discoveryDifficulty) continue;
    battle.consideredBy[actor.id] = true;
    seen.push({ battle, distance });
  }
  return seen;
}

/**
 * Проверяет бои при очередной разведке. Если охрана сама увидела нападение на свой
 * караван за пределами слышимости сигнала, она тоже получает обязательный приказ.
 */
export function observeBattles(
  snapshot: RegionPoiSnapshot,
  actor: RegionActor,
  group: RegionGroupSimulation,
): void {
  if (!canProtect(group) || isEscortDefense(group.awareness.maneuver)) return;
  const duty = findEscortDefense(snapshot.activeBattles, group.longTermGoal);
  const seen = detectBattles(snapshot.activeBattles, actor, group, duty?.battle);
  if (duty && seen.some(({ battle }) => battle === duty.battle)) {
    return orderBattleAssist(snapshot, actor.id, duty.battle, { type: 'escort', side: duty.side });
  }
  const nearest = nearestVolunteerOrder(seen, snapshot, actor, group);
  if (nearest) orderBattleAssist(snapshot, actor.id, nearest.battle, nearest.order);
}

/** Бросаем на каждый обнаруженный бой, даже когда более близкий уже выбран. */
function nearestVolunteerOrder(
  seen: ReturnType<typeof detectBattles>,
  snapshot: RegionPoiSnapshot,
  actor: RegionActor,
  group: RegionGroupSimulation,
) {
  // startGroupBattles поддерживает порядок по ID. При равной дистанции выигрывает первый.
  let nearest: { battle: RegionBattle; distance: number; order: VolunteerOrder } | undefined;
  for (const { battle, distance } of seen) {
    const order = rollVolunteerOrder(snapshot.pois, actor, group, battle);
    if (order && (!nearest || distance < nearest.distance)) nearest = { battle, distance, order };
  }
  return nearest;
}
