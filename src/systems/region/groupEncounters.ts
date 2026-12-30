/**
 * Применяет решения игрока во время встречи с группой в POI. Исполнитель эффектов
 * сначала обновляет регион до времени разговора, затем здесь фиксируются защитники,
 * память об игроке и условия безопасного отхода. Бои NPC между собой ведёт groupBattle.ts.
 */
import { GROUP_NO_ATTACK_MINUTES } from '@/data/region.rules';
import type { StoreState } from '@/state/useGameState';
import { isBattleParticipant } from '@/systems/region/groupBattle';
import {
  applyObservations,
  finishChase,
  forgetObservation,
  invalidateAvoidance,
  resetGroupManeuver,
  updateEscapeRoute,
} from '@/systems/region/groupManeuver';
import { observeContact } from '@/systems/region/groupObservation';
import { patrolAnchorId } from '@/systems/region/groupPatrol';
import { resolveGroupProfile } from '@/systems/region/groupProfile';
import { isAvoided } from '@/systems/region/groupReaction';
import { canProtect, withinSupportRadius } from '@/systems/region/groupSupport';
import { regionDistance } from '@/systems/region/movement';
import { resolvePlayerRegionProfile } from '@/systems/region/playerProfile';
import type { GroupReaction } from '@/types/groupReaction.types';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';

/** Истёкшая память внутри долгого разговора не считается активной сценой входа. */
export function playerGroupObservation(poi: NonCellPoiNode, time: number) {
  const observation = poi.group?.awareness.observations[PLAYER_REGION_ACTOR_ID];
  return observation !== undefined && observation.until > time ? observation : undefined;
}

/** Состав фиксируется при выборе нападения, когда регион уже досчитан до времени встречи. */
function nearbyGuards(state: StoreState, target: NonCellPoiNode) {
  const { pois } = state.poiSlice;
  // Нападение на объект карты происходит в уже созданном регионе.
  const { activeBattles } = state.world.regions[target.rootCellId]!;
  const guards = [];
  for (const id of pois[target.rootCellId].childPoiIds) {
    const poi = pois[id] as NonCellPoiNode;
    if (!poi.group || patrolAnchorId(poi.group.longTermGoal) !== target.id) continue;
    if (!canProtect(poi.group)) continue;
    if (poi.pendingRemoval || isBattleParticipant(activeBattles, id)) continue;
    // Отряд и его цель — прямые дети клетки с позициями на карте.
    const distance = regionDistance(poi.regionPosition!, target.regionPosition!);
    if (withinSupportRadius(distance)) guards.push(id);
  }
  return guards.sort();
}

/**
 * При нападении игрока сохраняет в текущей сцене список защитников и гарнизон места.
 * Участники узнают игрока, даже если до нападения он подкрался незамеченным.
 */
export function startGroupBattle(state: StoreState, target: NonCellPoiNode) {
  // Effect исполняется при выборе действия в текущей встрече.
  const interaction = state.interactionSlice.currentInteraction!;
  const defenders = nearbyGuards(state, target);
  if (target.group) defenders.unshift(target.id);
  else if (target.population) interaction.garrisonHeadcount = target.population.headcount;
  interaction.groupDefenderIds = defenders;
  for (const id of defenders) {
    noticePlayerByGroup(state, state.poiSlice.pois[id] as NonCellPoiNode);
  }
}

/**
 * Даёт время уйти после встречи. Если был выбран бой, передышка касается всех
 * участвовавших защитников, иначе только текущего собеседника.
 */
export function grantGroupReprieve(state: StoreState, target: NonCellPoiNode) {
  // Передышку запрашивает действие текущей встречи, отдельно или в конце тестового боя.
  const defenders = state.interactionSlice.currentInteraction!.groupDefenderIds;
  for (const id of defenders ?? [target.id]) {
    // За прошедшее время защитник мог погибнуть в другом бою или покинуть карту.
    const defender = state.poiSlice.pois[id] as NonCellPoiNode | undefined;
    if (defender && !defender.pendingRemoval) grantReprieve(defender, state.world.currentTime);
  }
}

function grantReprieve(poi: NonCellPoiNode, time: number) {
  const record = playerGroupObservation(poi, time);
  // За время сцены память могла истечь. Передышка не восстанавливает старую реакцию.
  if (!record) return;
  // playerGroupObservation вернул запись из этой памяти.
  const awareness = poi.group!.awareness;
  if (isAvoided(PLAYER_REGION_ACTOR_ID, record)) invalidateAvoidance(awareness);
  record.ignoreUntil = time + GROUP_NO_ATTACK_MINUTES * 60_000;
  record.until = Math.max(record.until, record.ignoreUntil);
  if (record.threat === 'scripted') updateEscapeRoute(awareness, time);
  else if (record.threat) {
    delete record.threat;
    finishChase(awareness, time);
  }
  if (
    awareness.maneuver.type === 'pursue' &&
    awareness.maneuver.targetId === PLAYER_REGION_ACTOR_ID
  )
    resetGroupManeuver(awareness);
}

/** Открытый контакт обновляет знания об игроке, сохраняя остальные цели и известную реакцию. */
export function noticePlayerByGroup(
  state: StoreState,
  poi: NonCellPoiNode,
  reaction?: GroupReaction,
  memoryMinutes?: number,
): void {
  const group = resolveGroupProfile(state, poi);
  const previous = playerGroupObservation(poi, state.world.currentTime);
  // Встреча происходит на карте, для которой мир уже создал запись региона.
  const { activeBattles } = state.world.regions[poi.rootCellId]!;
  const record = observeContact(
    group,
    { ...resolvePlayerRegionProfile(state), position: state.party.regionPosition },
    group.reputation,
    state.world.currentTime,
    previous,
    { reaction, duration: memoryMinutes },
  );
  // Сцены встречи доступны мобильной группе с памятью на карте.
  const runtime = poi.group!;
  if (reaction !== undefined && previous) {
    // Снимаем старую задачу до выбора новой. Маршрут от других угроз сохраняется.
    const { awareness } = runtime;
    forgetObservation(awareness, PLAYER_REGION_ACTOR_ID, state.world.currentTime);
    if (
      previous.threat &&
      awareness.maneuver.type === 'flee' &&
      awareness.maneuver.task === 'withdraw'
    )
      resetGroupManeuver(awareness);
  }
  // Мобильная группа размещена непосредственно на карте.
  applyObservations(
    runtime,
    poi.regionPosition!,
    { [PLAYER_REGION_ACTOR_ID]: record },
    { activeBattles, pois: state.poiSlice.pois },
  );
}
