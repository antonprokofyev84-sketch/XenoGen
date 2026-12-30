/**
 * Готовит доступные игроку сведения об отрядах и боях для карты, обзора региона
 * и сцены нападения в POI. Здесь проверяется, какие имена и характеристики можно
 * показать. Обнаружение самого боя ещё не раскрывает состав его сторон.
 */
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { REGION_MAP_DEFINITIONS } from '@/data/initial/regions';
import { REGION_BATTLE_RULES } from '@/data/region.rules';
import { resolveFactionStatus } from '@/state/gameSlices/factions';
import type { StoreState } from '@/state/useGameState';
import { relationFactionId } from '@/systems/region/actors';
import { battleKey } from '@/systems/region/battleParticipants';
import { isTradeCaravan } from '@/systems/region/caravanRoute';
import { availableRegionPois } from '@/systems/region/groupBattle';
import { groupPower } from '@/systems/region/groupCharacteristics';
import { groupCourse } from '@/systems/region/groupMovement';
import { resolveGroupStats } from '@/systems/region/groupProfile';
import { isAvoided, reactionForEncounter } from '@/systems/region/groupReaction';
import { routeDepartureTime, routeDestination, routeTarget } from '@/systems/region/groupRoute';
import { regionEntry } from '@/systems/region/movement';
import { t } from '@/systems/text/i18n';
import { resolvePoiDisplayName } from '@/systems/world/locationPresentation';
import type { GroupComposition, GroupManeuver } from '@/types/groupReaction.types';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { PoiId } from '@/types/ids.types';
import type {
  PoiDiscoveryState,
  RegionBattle,
  RegionBattleSide,
  RegionGroupGoal,
  RegionGroupRoute,
  RegionMapEffect,
  RegionPoi,
  RegionSimulation,
} from '@/types/region.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';

type RegionView = Pick<RegionSimulation, 'cellId' | 'pois' | 'activeBattles' | 'currentTime'>;

function stayLabel(departAt: number, currentTime: number, trade: boolean) {
  const remaining = Math.max(0, Math.ceil((departAt - Math.round(currentTime)) / 60_000));
  return t(trade ? 'regionMap.groupTrading' : 'regionMap.groupWaiting', {
    hours: Math.floor(remaining / 60),
    minutes: remaining % 60,
  });
}

function routeLabel(
  route: RegionGroupRoute,
  poi: RegionPoi,
  { cellId, pois, currentTime }: RegionView,
): string {
  const trade = isTradeCaravan(poi.templateId);
  if (!routeDestination(route, poi.position, pois)) {
    const departure = routeDepartureTime(route);
    if (departure === undefined) return t('regionMap.groupStanding');
    return stayLabel(departure, currentTime, trade);
  }
  const target = routeTarget(route);
  switch (target.type) {
    case 'point':
      // Открытая симуляция всегда принадлежит клетке с картой.
      if (!route.stops.length && regionEntry(REGION_MAP_DEFINITIONS[cellId]!, target.position))
        return t('regionMap.groupLeaving');
      break;
    case 'poi': {
      const destination = pois[target.poiId];
      if (destination.discoveryState === 'revealed')
        return t('regionMap.groupTravelingTo', {
          name: resolvePoiDisplayName(destination.templateId),
        });
      break;
    }
  }
  return t(trade ? 'regionMap.groupOnTradeRoute' : 'regionMap.groupOnRoute');
}

function goalLabel(goal: RegionGroupGoal, poi: RegionPoi, view: RegionView): string {
  switch (goal.type) {
    case 'route':
      return routeLabel(goal, poi, view);
    case 'escort':
      return goal.returning ? t('regionMap.groupReturning') : t('regionMap.groupEscorting');
    case 'wander':
      return t('regionMap.groupRoaming');
    case 'stationary':
      return t('regionMap.groupStanding');
    case 'patrol':
      return goal.radius === 0 ? t('regionMap.groupGuarding') : t('regionMap.groupPatrolling');
  }
}

function activityLabel(
  maneuver: GroupManeuver,
  goal: RegionGroupGoal,
  poi: RegionPoi,
  view: RegionView,
): string {
  switch (maneuver.type) {
    case 'ordinary':
      return goalLabel(goal, poi, view);
    case 'assist':
      return t('regionMap.groupAssisting');
    case 'waitForBattle':
      return t('regionMap.groupWaitingForBattle');
    case 'pursue':
      if (maneuver.task === 'searchArea') return t('regionMap.groupSearching');
      return maneuver.targetId === PLAYER_REGION_ACTOR_ID
        ? t('regionMap.groupPursuingPlayer')
        : t('regionMap.groupPursuing');
    case 'flee':
      return maneuver.task === 'withdraw'
        ? t('regionMap.groupWithdrawing')
        : t('regionMap.groupEvading');
  }
}

/** У опознанной группы реакция на игрока определяет и подсказку, и цвет рамки. */
function groupMarker(poi: RegionPoi, view: RegionView) {
  const { group, discoveryState } = poi;
  if (!group || discoveryState !== 'revealed') return;
  const { observations, maneuver } = group.awareness;
  const activity = activityLabel(maneuver, group.longTermGoal, poi, view);
  let hint = group.employerFactionId
    ? t('regionMap.mercenaries', { activity, context: group.faction })
    : activity;
  const alert = observations[PLAYER_REGION_ACTOR_ID];
  const reaction = alert && reactionForEncounter(alert);
  if (reaction) {
    // После отрыва от игрока группа может обходить его при исходной нейтральной реакции.
    const fallback = isAvoided(PLAYER_REGION_ACTOR_ID, alert)
      ? 'regionMap.groupAvoidingPlayer'
      : 'regionMap.groupAlerted';
    const labels = {
      aggressive: 'regionMap.groupAggressive',
      cowardly: alert.threat ? 'regionMap.groupCowardly' : fallback,
      neutral: fallback,
    } as const;
    hint = t('regionMap.groupBehavior', { reaction: t(labels[reaction]), activity: hint });
  }
  return {
    hint,
    faction: group.faction,
    relation:
      reaction === 'aggressive'
        ? ('enemy' as const)
        : resolveFactionStatus(
            relationFactionId(group.faction, group.employerFactionId),
            group.reputation,
          ),
    maneuver: maneuver.type,
    pace: groupCourse(poi, view).pace,
  };
}

function battleGroupLabel(templateId: string, group: GroupComposition) {
  return t('regionMap.battleSide', {
    name: resolvePoiDisplayName(templateId),
    count: group.headcount,
    power: Math.round(groupPower(group) * 10) / 10,
  });
}

function knownBattleGroupLabel(poi: NonCellPoiNode | undefined) {
  if (poi?.details.discoveryState === 'revealed')
    return battleGroupLabel(poi.templateId, resolveGroupStats(poi));
}

/**
 * Состав защиты зафиксирован в момент нападения игрока. Показываем гарнизон
 * и только тех мобильных защитников, которых игрок опознал.
 */
export function describeGroupDefenders(state: StoreState) {
  // Блок разрешается в текущей встрече при входе в боевой Frame после startGroupBattle.
  const { garrisonHeadcount, groupDefenderIds } = state.interactionSlice.currentInteraction!;
  const lines = [t('regionMap.encounterDefenders')];
  if (garrisonHeadcount !== undefined)
    lines.push(t('regionMap.garrison', { count: garrisonHeadcount }));
  // startGroupBattle фиксирует список даже при отсутствии мобильных защитников.
  for (const id of groupDefenderIds!) {
    const label = knownBattleGroupLabel(state.poiSlice.pois[id] as NonCellPoiNode);
    if (label) lines.push(label);
  }
  return lines;
}

/** Показываем состав сторон только после опознания боя и самих участников. */
function visibleBattles(
  battles: readonly RegionBattle[],
  groupLabel: (id: PoiId) => string | undefined,
) {
  const describe = (side: RegionBattleSide) =>
    side
      .map(({ poiId }) => groupLabel(poiId))
      .filter(Boolean)
      .join(', ');
  return battles
    .filter((battle) => battle.discoveryState !== 'hidden')
    .map((battle) => {
      const { position, discoveryState, sides } = battle;
      const name = t('regionMap.battle');
      let details: string | undefined;
      if (discoveryState === 'revealed') {
        const [first, second] = sides.map(describe);
        details =
          first || second
            ? t('regionMap.battleParticipants', {
                first: first || t('regionMap.unknownParty'),
                second: second || t('regionMap.unknownParty'),
              })
            : t('regionMap.unidentifiedSides');
      }
      const label = details ? t('regionMap.groupTooltip', { name, state: details }) : name;
      return { id: battleKey(battle), ...position, discoveryState, name, details, label };
    });
}

/** Обзор читает последнюю фиксацию региона, в том числе при открытии из POI. */
export function regionOverview(
  discovered: readonly NonCellPoiNode[],
  activeBattles: readonly RegionBattle[] = [],
) {
  const byId = Object.fromEntries(discovered.map((poi) => [poi.id, poi]));
  const battles = visibleBattles(activeBattles, (id) => knownBattleGroupLabel(byId[id]));
  const available = availableRegionPois(byId, activeBattles);
  return { battles, destinations: discovered.filter(({ id }) => Object.hasOwn(available, id)) };
}

/** Эффект может подсказать, где находится ещё не обнаруженное место или сражение. */
function visibleMapEffect(effect: RegionMapEffect | undefined, discovery: PoiDiscoveryState) {
  if (effect && (effect.visibility === 'always' || discovery === 'revealed')) return effect.type;
}

/** Участников боя на карте заменяют общий значок и эффект самого боя. */
export function regionPoiPresentation(view: RegionView) {
  const { pois, activeBattles } = view;
  const medallions = [];
  const poiEffects = [];
  const available = availableRegionPois(pois, activeBattles);
  for (const [id, poi] of Object.entries(available)) {
    const { discoveryState, templateId } = poi;
    const type = visibleMapEffect(POI_TEMPLATES[templateId].mapEffect, discoveryState);
    if (type) poiEffects.push({ id, type });
    if (discoveryState === 'hidden') continue;
    medallions.push({
      id,
      templateId,
      discoveryState,
      ...groupMarker(poi, view),
    });
  }
  const battles = visibleBattles(activeBattles, (id) => {
    const poi = pois[id];
    if (poi.discoveryState !== 'revealed') return;
    // Участники активного боя всегда мобильные POI.
    return battleGroupLabel(poi.templateId, poi.group!);
  });
  const battleEffects = [];
  for (const battle of activeBattles) {
    const type = visibleMapEffect(REGION_BATTLE_RULES.mapEffect, battle.discoveryState);
    if (type) battleEffects.push({ id: battleKey(battle), type, ...battle.position });
  }
  return { medallions, poiEffects, battles, battleEffects };
}
