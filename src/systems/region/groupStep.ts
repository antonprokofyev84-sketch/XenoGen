/**
 * Определяет, сколько игрового времени все NPC могут двигаться без смены решения.
 * planGroupStep готовит движение и находит ближайшее событие. Вызывающий код выбирает
 * длительность не длиннее этого участка и вызывает finish один раз. Так встреча игрока
 * на середине пути останавливает все группы в один и тот же момент.
 * Этим расчётом пользуются stepRegion на карте и catchUpGroups в отсутствие игрока.
 */
import { REGION_BATTLE_RULES } from '@/data/region.rules';
import type { ActivePlayer } from '@/systems/region/actors';
import {
  advanceGroupAwareness,
  expireGroupAlerts,
  nextGroupAwarenessEvent,
} from '@/systems/region/groupAwareness';
import { availableRegionPois, resolveBattleTicks } from '@/systems/region/groupBattle';
import type { ChaseCrossing } from '@/systems/region/groupChase';
import {
  joinReinforcements,
  nextBattleAssists,
  nextGroupContacts,
  resumeWaitingGroups,
  startGroupBattles,
  waitForEngagedTargets,
} from '@/systems/region/groupContacts';
import {
  nextEscortEvent,
  respondToAttacks,
  signalEscorts,
  updateEscortReturns,
} from '@/systems/region/groupEscort';
import { releaseGroupTarget, sendGroupToFinish } from '@/systems/region/groupGoal';
import { moveRegionGroups, prepareGroupMovement } from '@/systems/region/groupMovement';
import type { GroupMovement } from '@/systems/region/groupMovement';
import { advanceRoutes } from '@/systems/region/groupRoute';
import type { RouteArrival } from '@/systems/region/groupRoute';
import { advanceGroupStamina } from '@/systems/region/groupStamina';
import { canInterceptPlayer } from '@/systems/region/playerIntercept';
import { nextRegionTick } from '@/systems/region/regionTime';
import type { RegionBattle, RegionPoiSnapshot } from '@/types/region.types';

/**
 * Находит ближайший контакт, подход подкрепления или боевой тик. При совпадении
 * сначала вводит прибывшие группы в бой. Первый залп возможен на тике, когда
 * с начала боя прошёл хотя бы один полный интервал между залпами.
 */
function planBattleEvents(
  snapshot: RegionPoiSnapshot,
  available: RegionPoiSnapshot['pois'],
  movement: GroupMovement,
  exact: boolean,
) {
  const { pois, activeBattles } = snapshot;
  const { heldPoiId, time } = movement;
  const contactPlan = exact ? nextGroupContacts(movement) : undefined;
  const assists = nextBattleAssists(movement);
  const tickAt = activeBattles.length
    ? nextRegionTick(time, REGION_BATTLE_RULES.tickMinutes)
    : Infinity;
  return {
    minutes: Math.min(contactPlan?.minutes ?? Infinity, assists.minutes, (tickAt - time) / 60_000),
    finish(minutes: number) {
      const end = time + minutes * 60_000;
      const due = minutes + 1e-9;
      let free = available;
      let started: RegionBattle[] = [];
      if (contactPlan && contactPlan.minutes <= due) {
        started = startGroupBattles(available, activeBattles, contactPlan.contacts, end, heldPoiId);
        free = availableRegionPois(pois, activeBattles);
      }
      const guards =
        exact && activeBattles.length
          ? respondToAttacks(snapshot, free, started, end, heldPoiId)
          : [];
      const arrivals = assists.minutes <= due ? [...assists.arrivals, ...guards] : guards;
      if (arrivals.length) {
        joinReinforcements(snapshot, free, arrivals, end);
        free = availableRegionPois(pois, activeBattles);
        waitForEngagedTargets(free, activeBattles, heldPoiId);
      }
      if (tickAt > Math.round(end)) return free;
      const battlesBeforeVolley = activeBattles.length;
      resolveBattleTicks(snapshot, tickAt);
      if (activeBattles.length < battlesBeforeVolley) {
        // Ожидавшие исхода боя сразу переоценивают свою выжившую цель. Победители
        // начнут движение и разведку на следующем участке, поэтому в free их пока нет.
        resumeWaitingGroups(snapshot, availableRegionPois(pois, activeBattles), end, heldPoiId);
      }
      return free;
    },
  };
}

/**
 * Готовит скорости свободных групп до расчёта перехвата игрока. В finish применяет
 * движение и бои, после чего разведку ведут только оставшиеся свободными отряды.
 */
export function planGroupStep(
  snapshot: RegionPoiSnapshot,
  heldPoiId?: string,
  time = snapshot.currentTime,
) {
  const { pois, activeBattles } = snapshot;
  const available = availableRegionPois(pois, activeBattles);
  updateEscortReturns(available, pois, heldPoiId);
  // Пока группа была занята разговором, цель могла вступить в бой или выйти из него.
  if (activeBattles.length) {
    signalEscorts(snapshot, available, heldPoiId);
    waitForEngagedTargets(available, activeBattles, heldPoiId);
  }
  resumeWaitingGroups(snapshot, available, time, heldPoiId);
  const movement = prepareGroupMovement(snapshot, available, time, heldPoiId);
  return planGroupTravel(snapshot, available, movement, 'exact');
}

/**
 * exact — на карте и в первые сутки отсутствия. Делим шестисекундный шаг по
 * событиям, чтобы не пропустить встречу между тиками. За каждый участок обновляем
 * выносливость, а в моменты наблюдений отряды могут заметить цель и сменить курс.
 *
 * approximate — только для времени сверх первых суток. Чтобы быстрее рассчитать
 * долгое отсутствие, переходим от события к событию без разведки и новых встреч.
 * Выносливость остаётся полной. Учитываем сроки стоянок и памяти. В начатых боях
 * важен порядок прибытия подкреплений и залпов. От момента победы зависит,
 * сколько времени останется у отряда на движение.
 */
export function planGroupTravel(
  snapshot: RegionPoiSnapshot,
  available: RegionPoiSnapshot['pois'],
  movement: GroupMovement,
  mode: 'exact' | 'approximate',
) {
  const { pois } = snapshot;
  const { heldPoiId, time } = movement;
  const exact = mode === 'exact';
  const battles = planBattleEvents(snapshot, available, movement, exact);
  return {
    movement,
    minutes: Math.min(
      movement.minutes,
      nextEscortEvent(movement, pois),
      battles.minutes,
      nextGroupAwarenessEvent(movement.pois, time, exact),
    ),
    finish(minutes: number, player?: ActivePlayer, crossings?: readonly ChaseCrossing[]) {
      const end = time + minutes * 60_000;
      if (exact) advanceGroupStamina(movement, minutes);
      const arrivals = moveRegionGroups(movement, minutes);
      const departures = advanceRoutes(pois, movement, end);
      // Если преследователь уже может перехватить игрока, пропускаем внеплановую
      // проверку в последней известной точке. При закрытом входе она сохраняется.
      if (player) {
        for (const id of arrivals) {
          if (canInterceptPlayer(pois[id], player.partyPosition)) arrivals.delete(id);
        }
      }
      const free = battles.finish(minutes);
      completeGroupRoutes(snapshot, free, departures);
      if (exact) {
        advanceGroupAwareness(snapshot, minutes, end, {
          observers: free,
          player,
          arrivals,
          heldPoiId,
          crossings,
        });
        updateEscortReturns(free, pois, heldPoiId);
      } else expireGroupAlerts(pois, end, time);
      return free;
    },
  };
}

/**
 * После обработки контактов удаляет с карты тех, кто успел уйти. Их ID нужны
 * основному стору при синхронизации. Охрана доходит до той же цели своим ходом.
 */
function completeGroupRoutes(
  snapshot: RegionPoiSnapshot,
  free: RegionPoiSnapshot['pois'],
  departures: readonly RouteArrival[],
) {
  for (const { id, finish } of departures) {
    if (!free[id]) continue;
    delete snapshot.pois[id];
    delete free[id];
    snapshot.departedPoiIds.push(id);
    for (const { group, position } of Object.values(snapshot.pois)) {
      if (!group) continue;
      const goal = group.longTermGoal;
      if (goal.type === 'escort' && goal.escortTargetId === id) {
        sendGroupToFinish(group, finish);
      } else if (goal.type === 'patrol') releaseGroupTarget(group, id, position, snapshot.cellId);
    }
  }
}
