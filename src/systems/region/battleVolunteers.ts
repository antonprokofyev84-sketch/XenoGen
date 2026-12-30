/**
 * Доброволец запоминает выбор при обнаружении боя, следит за мотивами в пути
 * и проверяет изменение шанса только один раз, когда достигнет центра боя.
 */
import {
  createGroupActor,
  groupAffiliation,
  relationFactionId,
  sameCaravan,
} from '@/systems/region/actors';
import {
  battleMotives,
  battleRelations,
  interventionChance,
} from '@/systems/region/battleIntervention';
import type { BattleMember } from '@/systems/region/battleIntervention';
import { battleKey } from '@/systems/region/battleParticipants';
import { resetGroupManeuver } from '@/systems/region/groupManeuver';
import { hasElapsed } from '@/systems/region/groupObservation';
import { rollIntent } from '@/systems/region/groupReaction';
import { rollChance } from '@/systems/rolls/rng';
import type {
  GroupAwareness,
  GroupIntent,
  RegionActor,
  RegionGroupSimulation,
} from '@/types/groupReaction.types';
import type { PoiId } from '@/types/ids.types';
import type {
  RegionBattle,
  RegionBattleSide,
  RegionPoi,
  RegionPoiSnapshot,
  VolunteerOrder,
} from '@/types/region.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';

type Pois = RegionPoiSnapshot['pois'];

function members(pois: Pois, side: RegionBattleSide) {
  return side.map(({ poiId }) => createGroupActor(poiId, pois[poiId]));
}

export function battleMembers(pois: Pois, battle: RegionBattle) {
  return [members(pois, battle.sides[0]), members(pois, battle.sides[1])] as const;
}

type Affiliation = Pick<RegionActor, 'id' | 'escortTargetId' | 'faction'>;

/** Участие своего каравана оставляет только обязательную защиту, в том числе в пути. */
function volunteerRelations(actor: Affiliation, sides: readonly [Affiliation[], Affiliation[]]) {
  if (sides.some((side) => side.some((member) => sameCaravan(actor, member)))) return;
  return battleRelations(actor.faction, sides);
}

/** Перед разведкой память уже очищена. Подкрепление может прибыть до очистки на этой отметке. */
function volunteerIntent(awareness: GroupAwareness, member: BattleMember, arrivedAt?: number) {
  const known = awareness.observations[member.id];
  if (!known || (arrivedAt !== undefined && hasElapsed(known.until, arrivedAt)))
    return rollIntent(member.relation);
  // Сценарная реакция без намерения сама по себе не даёт мотива вмешиваться.
  return known.intent ?? 'neutral';
}

/** Собираем только живых участников. Потеря отряда не добавляет новых ID и не требует бросков. */
function participantIntents(
  awareness: GroupAwareness,
  members: readonly BattleMember[],
  previous: VolunteerOrder['intents'] = {},
  arrivedAt?: number,
) {
  const intents: Record<PoiId, GroupIntent> = {};
  for (const member of members) {
    intents[member.id] = previous[member.id] ?? volunteerIntent(awareness, member, arrivedAt);
  }
  return intents;
}

/** Приказ запоминает мотивы до прибытия. Память встреч и погонь не меняется. */
export function rollVolunteerOrder(
  pois: Pois,
  actor: RegionActor,
  group: RegionGroupSimulation,
  battle: RegionBattle,
): VolunteerOrder | undefined {
  const sides = battleMembers(pois, battle);
  const participants = volunteerRelations(actor, sides);
  if (!participants) return;
  const intents = participantIntents(group.awareness, participants);
  const motives = battleMotives(participants, intents);
  if (!motives) return;
  const { confirm, side } = motives;
  if (confirm && rollIntent(confirm.relation) !== intents[confirm.id]) return;

  const pStart = interventionChance(group.groupReactionRules, motives, sides, actor);
  if (rollChance(pStart / 100)) return { type: 'volunteer', side, intents, pStart };
}

function* approachingVolunteers(
  pois: Record<PoiId, RegionPoi | NonCellPoiNode>,
  battle: RegionBattle,
) {
  const key = battleKey(battle);
  for (const id of Object.keys(pois).sort()) {
    const awareness = pois[id].group?.awareness;
    if (awareness?.maneuver.type !== 'assist') continue;
    const { battleId, order } = awareness.maneuver;
    if (battleId !== key || order.type !== 'volunteer') continue;
    yield { actor: groupAffiliation(id, pois[id]), awareness, order };
  }
}

/** Пересматриваем действующие приказы по полному составу после залпа или прибытия. */
export function reviewVolunteers(
  pois: Record<PoiId, RegionPoi | NonCellPoiNode>,
  battle: RegionBattle,
  arrivedAt?: number,
) {
  const membersOf = (side: RegionBattleSide) =>
    side.map(({ poiId }) => groupAffiliation(poiId, pois[poiId]));
  const sides = [membersOf(battle.sides[0]), membersOf(battle.sides[1])] as const;
  for (const { actor, awareness, order } of approachingVolunteers(pois, battle)) {
    const participants = volunteerRelations(actor, sides);
    if (!participants) {
      resetGroupManeuver(awareness);
      continue;
    }
    order.intents = participantIntents(awareness, participants, order.intents, arrivedAt);
    const motives = battleMotives(participants, order.intents);
    if (motives?.side !== order.side) resetGroupManeuver(awareness);
  }
}

/** Обе вероятности в процентах. Их отношение уже является долей для rollChance. */
export function acceptsBattle(
  group: RegionGroupSimulation,
  order: VolunteerOrder,
  sides: ReturnType<typeof battleMembers>,
) {
  const participants = battleRelations(
    relationFactionId(group.faction, group.employerFactionId),
    sides,
  );
  const motives = battleMotives(participants, order.intents);
  if (motives?.side !== order.side) return false;
  const pNow = interventionChance(group.groupReactionRules, motives, sides, group);
  return pNow >= order.pStart || rollChance(pNow / order.pStart);
}
