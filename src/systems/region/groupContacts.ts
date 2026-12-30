/**
 * Определяет момент, когда погоня одного NPC за другим превращается в бой,
 * а идущий на помощь отряд становится его участником. groupStep.ts сначала
 * узнаёт время ближайшего контакта, затем передвигает группы и вызывает
 * startGroupBattles и joinReinforcements. Сами залпы рассчитывает groupBattle.ts.
 */
import { FACTION_RELATIONS } from '@/data/initial/factionRelations';
import { ESCORT_RULES, REGION_POI_CONTACT_DISTANCE } from '@/data/region.rules';
import {
  createGroupActor,
  groupAffiliation,
  resolveActorRelation,
  sameCaravan,
} from '@/systems/region/actors';
import { vetoesSide } from '@/systems/region/battleIntervention';
import { battleKey, createParticipant } from '@/systems/region/battleParticipants';
import { acceptsBattle, battleMembers, reviewVolunteers } from '@/systems/region/battleVolunteers';
import {
  appendFighters,
  battleOf,
  createRegionBattle,
  shuffleFighters,
} from '@/systems/region/groupBattle';
import {
  applyObservations,
  resetGroupManeuver,
  setGroupManeuver,
} from '@/systems/region/groupManeuver';
import type { GroupMovement } from '@/systems/region/groupMovement';
import { observeContact } from '@/systems/region/groupObservation';
import { availableGuards, knownSupport } from '@/systems/region/groupSupport';
import { firstContactTime, poiContactTime } from '@/systems/region/movement';
import type { PoiId } from '@/types/ids.types';
import type {
  BattleOrder,
  RegionBattle,
  RegionBattleContact,
  RegionBattleFighter,
  RegionPoi,
  RegionPoiSnapshot,
} from '@/types/region.types';

/**
 * Приказывает идти к центру боя. До прибытия отряд движется по карте и сам может
 * попасть под удар. Охрана вступает с расстояния поддержки, доброволец идёт ближе.
 */
export function orderBattleAssist(
  snapshot: RegionPoiSnapshot,
  poiId: PoiId,
  battle: RegionBattle,
  order: BattleOrder,
): void {
  // Наблюдатели и охрана выбраны из свободных мобильных групп.
  const group = snapshot.pois[poiId].group!;
  battle.consideredBy[poiId] = true;
  setGroupManeuver(group, { type: 'assist', battleId: battleKey(battle), order });
}

interface BattleArrival {
  poiId: PoiId;
  battleId: string;
}

/** Планируем только свободных участников. Время входа в радиус может быть нулевым. */
export function nextBattleAssists({ pois, paths }: GroupMovement) {
  const arrivals: BattleArrival[] = [];
  let minutes = Infinity;
  for (const [id, path] of Object.entries(paths)) {
    const poi = pois[id];
    const maneuver = path.group.awareness.maneuver;
    if (maneuver.type !== 'assist') continue;
    // Конечная цель assist всегда совпадает с центром действующего боя.
    const center = path.destination!;
    const offset = { x: poi.position.x - center.x, y: poi.position.y - center.y };
    const radius =
      maneuver.order.type === 'escort' ? ESCORT_RULES.supportRadius : REGION_POI_CONTACT_DISTANCE;
    const time = firstContactTime(offset, path.velocity, radius);
    if (!Number.isFinite(time) || time > minutes + 1e-9) continue;
    if (time < minutes - 1e-9) arrivals.length = 0;
    minutes = Math.min(minutes, time);
    arrivals.push({ poiId: id, battleId: maneuver.battleId });
  }
  return { minutes, arrivals };
}

/**
 * Стороны упорядочены по ID. Инициатор нужен для сигнала своей охране,
 * а добровольцы могут выбрать любую сторону, в том числе при взаимной погоне.
 */
export function battleContact(
  pursuerId: PoiId,
  targetId: PoiId,
  mutual = false,
): RegionBattleContact {
  return {
    initiatorId: mutual ? null : pursuerId,
    pair: pursuerId < targetId ? [pursuerId, targetId] : [targetId, pursuerId],
  };
}

/** Пути есть только у свободных отрядов NPC, включая неподвижные. Собеседник игрока исключён. */
function pursuitContacts(paths: GroupMovement['paths']): RegionBattleContact[] {
  const contacts: RegionBattleContact[] = [];
  for (const [id, { group }] of Object.entries(paths)) {
    const { maneuver } = group.awareness;
    if (maneuver.type !== 'pursue') continue;
    const { targetId } = maneuver;
    const target = paths[targetId];
    if (!target) continue;
    const reverse = target.group.awareness.maneuver;
    const mutual = reverse.type === 'pursue' && reverse.targetId === id;
    // Взаимную погоню учитываем со стороны меньшего ID.
    if (mutual && id > targetId) continue;
    contacts.push(battleContact(id, targetId, mutual));
  }
  return contacts.sort(({ pair: [a, b] }, { pair: [c, d] }) => {
    if (a !== c) return a < c ? -1 : 1;
    if (b === d) return 0;
    return b < d ? -1 : 1;
  });
}

/**
 * Ищет самое раннее сближение преследователя с целью по их относительной скорости.
 * Одновременные встречи возвращает вместе, чтобы обработать их до следующего движения.
 */
export function nextGroupContacts({ pois, paths }: GroupMovement) {
  let minutes = Infinity;
  let contacts: RegionBattleContact[] = [];
  for (const contact of pursuitContacts(paths)) {
    const [a, b] = contact.pair;
    const time = poiContactTime(
      pois[a].position,
      paths[a].velocity,
      pois[b].position,
      paths[b].velocity,
    );
    if (time < minutes - 1e-9) {
      minutes = time;
      contacts = [contact];
    } else if (Number.isFinite(time) && Math.abs(time - minutes) <= 1e-9) {
      contacts.push(contact);
    }
  }
  return { minutes, contacts };
}

/** У цели уже есть противник. Дожидаемся исхода даже после истечения обычной памяти. */
export function waitForEngagedTargets(
  pois: RegionPoiSnapshot['pois'],
  battles: readonly RegionBattle[],
  heldPoiId?: PoiId,
) {
  for (const [id, { group }] of Object.entries(pois)) {
    if (id === heldPoiId || group?.awareness.maneuver.type !== 'pursue') continue;
    const { targetId } = group.awareness.maneuver;
    const battle = battleOf(battles, targetId);
    if (!battle) continue;
    battle.consideredBy[id] = true;
    setGroupManeuver(group, { type: 'waitForBattle', targetId });
  }
}

/** Выжившую цель оцениваем один раз. Удалённая цель уже снята в releaseGroupTarget. */
export function resumeWaitingGroups(
  { pois, activeBattles }: RegionPoiSnapshot,
  free: RegionPoiSnapshot['pois'],
  time: number,
  heldPoiId?: PoiId,
) {
  const ready = [];
  for (const id in free) {
    const { group, position } = free[id];
    if (id === heldPoiId || group?.awareness.maneuver.type !== 'waitForBattle') continue;
    const { targetId } = group.awareness.maneuver;
    if (free[targetId]) ready.push({ id, group, position, targetId });
  }
  if (!ready.length) return;
  const guards = availableGuards(free, heldPoiId);
  ready.sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const { id, group, position, targetId } of ready) {
    const { awareness, longTermGoal } = group;
    const target = createGroupActor(targetId, free[targetId]);
    const relation = resolveActorRelation(createGroupActor(id, free[id]), target, group.reputation);
    const record = observeContact(group, target, relation, time, undefined, {
      // Ожидание продолжает погоню. Даже после истечения памяти заново выбираем только действие.
      intent: 'hostile',
      guards: knownSupport(guards, target, awareness, time),
    });
    resetGroupManeuver(awareness);
    const center =
      longTermGoal.type === 'escort' ? pois[longTermGoal.escortTargetId].position : undefined;
    applyObservations(
      group,
      position,
      { [targetId]: record },
      {
        escortCenter: center,
        activeBattles,
        pois,
      },
    );
  }
}

function engage(poi: RegionPoi, battle: RegionBattle) {
  poi.position = { ...battle.position };
  // Контакты и вступления запланированы только для мобильных POI.
  resetGroupManeuver(poi.group!.awareness);
}

/** Прямой контакт занимает отряд до проверки его прибытия к чужому бою. */
export function startGroupBattles(
  pois: Record<PoiId, RegionPoi>,
  activeBattles: RegionBattle[],
  contacts: readonly RegionBattleContact[],
  time: number,
  heldPoiId?: PoiId,
): RegionBattle[] {
  const started: RegionBattle[] = [];
  const engaged = new Set<PoiId>();
  for (const contact of contacts) {
    if (contact.pair.some((id) => engaged.has(id))) continue;
    const battle = createRegionBattle(pois, contact, time);
    started.push(battle);
    activeBattles.push(battle);
    for (const id of contact.pair) {
      engaged.add(id);
      engage(pois[id], battle);
    }
  }
  activeBattles.sort((a, b) => (battleKey(a) < battleKey(b) ? -1 : 1));
  waitForEngagedTargets(pois, activeBattles, heldPoiId);
  return started;
}

/** Приказы могли измениться из-за перехвата или сигнала охраны в ту же отметку. */
function pendingArrivals(free: RegionPoiSnapshot['pois'], arrivals: readonly BattleArrival[]) {
  const candidates = new Map<string, Record<PoiId, BattleOrder>>();
  for (const { poiId, battleId } of arrivals) {
    const maneuver = free[poiId]?.group?.awareness.maneuver;
    if (maneuver?.type !== 'assist' || maneuver.battleId !== battleId) continue;
    const orders = candidates.get(battleId);
    if (orders) orders[poiId] = maneuver.order;
    else candidates.set(battleId, { [poiId]: maneuver.order });
  }

  return candidates;
}

type Arrival = ReturnType<typeof groupAffiliation> & { order: BattleOrder };

function incompatibleReinforcement(volunteer: Arrival, other: Arrival) {
  if (sameCaravan(volunteer, other)) return true;
  const sameSide = volunteer.order.side === other.order.side;
  if (vetoesSide(FACTION_RELATIONS[volunteer.faction][other.faction], sameSide)) return true;
  return (
    other.order.type === 'volunteer' &&
    vetoesSide(FACTION_RELATIONS[other.faction][volunteer.faction], sameSide)
  );
}

/** Прогноз общий. Охрана обязательна, а несовместимые добровольцы имеют приоритет по ID. */
function acceptArrivals(
  pois: RegionPoiSnapshot['pois'],
  battle: RegionBattle,
  orders: Record<PoiId, BattleOrder>,
) {
  const sides = battleMembers(pois, battle);
  const candidates = Object.keys(orders)
    .sort()
    .map((id) => ({ ...groupAffiliation(id, pois[id]), order: orders[id] }));
  const accepted = candidates.filter(({ order }) => order.type === 'escort');
  for (const candidate of candidates) {
    const { id, order } = candidate;
    if (order.type === 'escort') continue;
    // В список попали мобильные группы с действующим манёвром assist.
    const group = pois[id].group!;
    if (
      accepted.some((other) => incompatibleReinforcement(candidate, other)) ||
      !acceptsBattle(group, order, sides)
    ) {
      resetGroupManeuver(group.awareness);
      continue;
    }
    accepted.push(candidate);
  }
  return accepted
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map(({ id, order }) => ({ id, battle, side: order.side }));
}

export function joinReinforcements(
  snapshot: RegionPoiSnapshot,
  free: RegionPoiSnapshot['pois'],
  arrivals: readonly BattleArrival[],
  arrivedAt: number,
) {
  const { pois, activeBattles } = snapshot;
  const candidates = pendingArrivals(free, arrivals);
  const accepted = activeBattles.flatMap((battle) => {
    const orders = candidates.get(battleKey(battle));
    return orders ? acceptArrivals(pois, battle, orders) : [];
  });
  const changed = new Set<RegionBattle>();
  const reinforced = new Set<RegionBattleFighter[]>();
  for (const { id, battle, side } of accepted) {
    const participant = createParticipant(id, pois[id]);
    battle.sides[side].push(participant);
    if (battle.queues) {
      const queue = battle.queues[side];
      appendFighters(queue, id, participant.initialHeadcount);
      reinforced.add(queue);
    }
    engage(pois[id], battle);
    changed.add(battle);
  }
  // Перед первым залпом очередь создаст сам бой. После него каждую сторону мешаем один раз.
  for (const queue of reinforced) shuffleFighters(queue);
  for (const battle of changed) reviewVolunteers(pois, battle, arrivedAt);
}
