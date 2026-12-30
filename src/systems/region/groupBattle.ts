/**
 * Сражения между отрядами NPC на карте региона. groupContacts.ts передаёт сюда
 * встретившиеся группы, а groupStep.ts вызывает resolveBattleTicks в момент залпа.
 * Живые отряды остаются в списке POI, но на время боя исключаются из движения.
 * Здесь меняется их реальная численность. ID уничтоженных групп передаём в мир,
 * а после последнего залпа battlefield.ts решает, появится ли на карте место битвы.
 */
import { REGION_BATTLE_RULES } from '@/data/region.rules';
import {
  battleKey,
  battleLosses,
  combatPoi,
  createParticipant,
} from '@/systems/region/battleParticipants';
import { reviewVolunteers } from '@/systems/region/battleVolunteers';
import { rollBattlefield } from '@/systems/region/battlefield';
import { releaseGroupTarget } from '@/systems/region/groupGoal';
import { resetGroupManeuver } from '@/systems/region/groupManeuver';
import { gameRng, randomInt } from '@/systems/rolls/rng';
import type { PoiId } from '@/types/ids.types';
import type {
  RegionBattle,
  RegionBattleContact,
  RegionBattleFighter,
  RegionBattleSide,
  RegionPoi,
  RegionPoiSnapshot,
  ResolvedRegionLevels,
} from '@/types/region.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';

const tickMs = REGION_BATTLE_RULES.tickMinutes * 60_000;

/**
 * Мировое событие может удалить участника между залпами. Если на его стороне
 * кто-то остался, сохраняем потери ушедшего для будущего места битвы. Если сторона
 * опустела, отменяем бой без победителя. Возвращаем изменённый бой в обоих случаях,
 * чтобы проверить приказы после удаления всех отрядов этой отметки.
 */
export function withdrawBattleGroup(
  battles: RegionBattle[],
  id: PoiId,
  headcount: number,
  regionLevels: ResolvedRegionLevels,
): RegionBattle | undefined {
  for (const [battleIndex, battle] of battles.entries()) {
    for (const [sideIndex, side] of battle.sides.entries()) {
      const index = side.findIndex(({ poiId }) => poiId === id);
      if (index < 0) continue;
      const [participant] = side.splice(index, 1);
      if (battle.queues) {
        battle.queues[sideIndex] = battle.queues[sideIndex].filter(({ poiId }) => poiId !== id);
      }
      if (side.length === 0) battles.splice(battleIndex, 1);
      else battle.departed.push(battleLosses(participant, headcount, regionLevels));
      return battle;
    }
  }
}

/** Завершение или отмена боя снимает только задачу помощи этому бою. */
function clearFinishedAssists(
  pois: Iterable<RegionPoi | NonCellPoiNode>,
  battles: readonly RegionBattle[],
): void {
  for (const { group } of pois) {
    if (!group) continue;
    const { maneuver } = group.awareness;
    if (
      maneuver.type === 'assist' &&
      !battles.some((battle) => battleKey(battle) === maneuver.battleId)
    )
      resetGroupManeuver(group.awareness);
  }
}

/** После всех удалений сверяем приказы с оставшимся составом, не расходуя RNG. */
export function reviewAfterWithdrawals(
  pois: Record<PoiId, RegionPoi | NonCellPoiNode>,
  activeBattles: readonly RegionBattle[],
  changed: ReadonlySet<RegionBattle>,
) {
  clearFinishedAssists(Object.values(pois), activeBattles);
  for (const battle of changed) {
    if (activeBattles.includes(battle)) reviewVolunteers(pois, battle);
  }
}

export function battleOf(battles: readonly RegionBattle[], id: PoiId) {
  return battles.find(({ sides }) => sides.some((side) => side.some(({ poiId }) => poiId === id)));
}

export function isBattleParticipant(battles: readonly RegionBattle[], id: PoiId): boolean {
  return battleOf(battles, id) !== undefined;
}

/** Карта и обзор исключают из доступных POI всех участников, в том числе скрытых. */
export function availableRegionPois<T>(
  pois: Record<PoiId, T>,
  battles: readonly RegionBattle[],
): Record<PoiId, T> {
  if (!battles.length) return pois;
  const available = { ...pois };
  for (const battle of battles) {
    for (const side of battle.sides) {
      for (const { poiId } of side) delete available[poiId];
    }
  }
  return available;
}

function rollAdvantage(): RegionBattle['advantage'] {
  const roll = gameRng();
  const chance = REGION_BATTLE_RULES.advantageChancePerSide;
  if (roll < chance) return 0;
  if (roll < 1 - chance) return null;
  return 1;
}

/** Условия фиксируются при контакте. До первого тика обе группы сохраняют весь состав. */
export function createRegionBattle(
  pois: Record<PoiId, RegionPoi>,
  { pair, initiatorId }: RegionBattleContact,
  time: number,
): RegionBattle {
  const [aId, bId] = pair;
  const a = pois[aId];
  const b = pois[bId];
  return {
    pair,
    initiatorId,
    consideredBy: {},
    position: { x: (a.position.x + b.position.x) / 2, y: (a.position.y + b.position.y) / 2 },
    discoveryState:
      a.discoveryState === 'revealed' && b.discoveryState === 'revealed' ? 'revealed' : 'hidden',
    sides: [[createParticipant(aId, a)], [createParticipant(bId, b)]],
    queues: null,
    departed: [],
    advantage: rollAdvantage(),
    startedAt: Math.round(time),
  };
}

function hitThreshold(advantage: RegionBattle['advantage'], side: number): number {
  const thresholds = REGION_BATTLE_RULES.hitThreshold;
  if (advantage === null) return thresholds.even;
  if (advantage === side) return thresholds.advantage;
  return thresholds.disadvantage;
}

function rollVolley(headcount: number, threshold: number): number {
  let hits = 0;
  for (let i = 0; i < headcount; i++) {
    if (randomInt(1, REGION_BATTLE_RULES.dieSides) <= threshold) hits++;
  }
  return hits;
}

export function appendFighters(queue: RegionBattleFighter[], poiId: PoiId, headcount: number) {
  for (let i = 0; i < headcount; i++) queue.push({ poiId, damageTaken: 0 });
}

/** Фишер — Йетс. При пополнении раненые меняют места вместе со своими ранениями. */
export function shuffleFighters(queue: RegionBattleFighter[]) {
  for (let i = queue.length - 1; i > 0; i--) {
    const j = randomInt(0, i);
    [queue[i], queue[j]] = [queue[j], queue[i]];
  }
}

function initialQueue(pois: RegionPoiSnapshot['pois'], side: RegionBattleSide) {
  const queue: RegionBattleFighter[] = [];
  for (const participant of side) {
    appendFighters(queue, participant.poiId, combatPoi(pois, participant).group.headcount);
  }
  shuffleFighters(queue);
  return queue;
}

function volleyDamage(pois: RegionPoiSnapshot['pois'], battle: RegionBattle, side: 0 | 1) {
  const threshold = hitThreshold(battle.advantage, side);
  let damage = 0;
  for (const participant of battle.sides[side]) {
    const { headcount, fighterPower } = combatPoi(pois, participant).group;
    damage += rollVolley(headcount, threshold) * fighterPower;
  }
  return damage;
}

/** Остаток одного залпа переносится между бойцами любых отрядов этой стороны. */
function applyDamage(
  pois: RegionPoiSnapshot['pois'],
  queue: RegionBattleFighter[],
  damage: number,
) {
  // При длинной очереди погрешность вычитаний накапливается. Допуск берём
  // от исходного урона залпа, чтобы учесть её и у последнего бойца.
  const tolerance = 1e-12 * damage;
  let lost = 0;
  while (lost < queue.length && damage > tolerance) {
    const fighter = queue[lost];
    const { group } = combatPoi(pois, fighter);
    const health = group.fighterPower - fighter.damageTaken;
    if (health - damage > tolerance) {
      fighter.damageTaken += damage;
      break;
    }
    damage -= health;
    group.headcount--;
    lost++;
  }
  queue.splice(0, lost);
}

function removeDefeatedGroups(pois: Record<PoiId, RegionPoi>, battle: RegionBattle) {
  const loserIds: PoiId[] = [];
  for (const side of battle.sides) {
    for (let index = 0; index < side.length; ) {
      const participant = side[index];
      const { group, regionLevelOverrides } = combatPoi(pois, participant);
      if (group.headcount > 0) {
        index++;
        continue;
      }
      battle.departed.push(battleLosses(participant, 0, regionLevelOverrides));
      loserIds.push(participant.poiId);
      side.splice(index, 1);
      delete pois[participant.poiId];
    }
  }
  return loserIds;
}

/** Сначала стреляют все живые на начало тика, затем обе стороны одновременно несут потери. */
export function resolveRegionBattleTick(
  pois: Record<PoiId, RegionPoi>,
  battle: RegionBattle,
): PoiId[] {
  const [a, b] = battle.sides;
  for (const side of battle.sides) side.sort((x, y) => (x.poiId < y.poiId ? -1 : 1));
  battle.queues ??= [initialQueue(pois, a), initialQueue(pois, b)];

  const damageA = volleyDamage(pois, battle, 0);
  const damageB = volleyDamage(pois, battle, 1);
  applyDamage(pois, battle.queues[0], damageB);
  applyDamage(pois, battle.queues[1], damageA);

  return removeDefeatedGroups(pois, battle);
}

/** Сперва снимаем цели у оставшихся отрядов. Удаление узлов мира произойдёт при синхронизации. */
function recordDefeat(snapshot: RegionPoiSnapshot, id: PoiId) {
  snapshot.defeatedPoiIds.push(id);
  for (const { group, position } of Object.values(snapshot.pois)) {
    if (group) releaseGroupTarget(group, id, position, snapshot.cellId);
  }
}

/** На общей отметке стреляют бои, прожившие полный интервал с момента контакта. */
export function resolveBattleTicks(snapshot: RegionPoiSnapshot, tickAt: number): void {
  const { pois, activeBattles } = snapshot;
  for (const battle of [...activeBattles]) {
    if (tickAt - battle.startedAt < tickMs) continue;
    const defeated = resolveRegionBattleTick(pois, battle);
    if (!defeated.length) continue;
    for (const id of defeated) recordDefeat(snapshot, id);

    if (battle.sides.every((side) => side.length > 0)) {
      reviewVolunteers(pois, battle);
    } else {
      rollBattlefield(snapshot, battle);
      activeBattles.splice(activeBattles.indexOf(battle), 1);
      clearFinishedAssists(Object.values(pois), activeBattles);
    }
  }
}
