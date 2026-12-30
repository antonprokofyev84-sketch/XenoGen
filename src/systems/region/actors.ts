/**
 * Собирает для разведки общие данные о возможных целях — отрядах NPC и партии
 * игрока на открытой карте. Один и тот же взгляд на принадлежность и силу цели
 * используют наблюдение в groupAwareness.ts и добровольцы в groupAssistance.ts.
 */
import { FACTION_RELATIONS } from '@/data/initial/factionRelations';
import { PLAYER_DETECTION_DIFFICULTY, PLAYER_TRAVEL_MODES } from '@/data/region.rules';
import type { RegionActor, RegionGroupSimulation } from '@/types/groupReaction.types';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { FactionId } from '@/types/ids.types';
import type { MobilePoiData, RegionPoi, RegionSimulation } from '@/types/region.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';

export type ActivePlayer = Pick<RegionSimulation, 'partyPosition' | 'playerProfile' | 'travelMode'>;

/** До ухода с карты наёмник выступает от имени нанимателя. У статичного POI фракции может не быть. */
export function relationFactionId<T extends FactionId | undefined>(
  faction: T,
  employerFactionId?: FactionId,
): FactionId | T {
  return employerFactionId ?? faction;
}

/** Одна принадлежность и для снимка региона, и для пересмотра приказов при удалении POI из мира. */
export function groupAffiliation(id: string, poi: RegionPoi | NonCellPoiNode) {
  // Участники боя, наблюдатели и добровольцы — мобильные группы.
  const { longTermGoal: goal, employerFactionId } = poi.group!;
  // У мобильного POI фракция обязательна в details, а в снимке — в профиле той же группы.
  const faction = 'details' in poi ? poi.details.faction! : poi.group!.faction;
  return {
    id,
    ...(goal.type === 'escort' && { escortTargetId: goal.escortTargetId }),
    faction: relationFactionId(faction, employerFactionId),
  };
}

/**
 * Наёмника считают частью фракции нанимателя. Свою тактику он получает отдельно
 * из groupProfile.ts, поэтому наёмник торговцев всё ещё ведёт себя как наёмник.
 */
export function createGroupActor(id: string, poi: RegionPoi): RegionActor {
  // В наблюдение попадают только мобильные POI и живые участники боя.
  const { group, regionLevelOverrides } = poi as MobilePoiData<RegionGroupSimulation>;
  return {
    ...groupAffiliation(id, poi),
    headcount: group.headcount,
    fighterPower: group.fighterPower,
    prosperity: regionLevelOverrides.prosperity,
    position: poi.position,
    discoveryDifficulty: poi.discoveryDifficulty,
  };
}

type CaravanMember = Pick<RegionActor, 'id' | 'escortTargetId'>;

/** Исключает из взаимной разведки сам отряд, его караван и остальных охранников. */
export function sameCaravan(actor: CaravanMember, target: CaravanMember) {
  return (
    actor.id === target.id ||
    actor.escortTargetId === target.id ||
    target.escortTargetId === actor.id ||
    (actor.escortTargetId !== undefined && actor.escortTargetId === target.escortTargetId)
  );
}

/** Координаты — ссылки на актуальный снимок, а не второе хранилище положения отрядов. */
export function createRegionActors(
  pois: Record<string, RegionPoi>,
  player?: ActivePlayer,
): Record<string, RegionActor> {
  const actors: Record<string, RegionActor> = {};
  for (const [id, poi] of Object.entries(pois)) {
    if (poi.group === undefined) continue;
    actors[id] = createGroupActor(id, poi);
  }
  if (player) {
    actors[PLAYER_REGION_ACTOR_ID] = {
      id: PLAYER_REGION_ACTOR_ID,
      ...player.playerProfile,
      position: player.partyPosition,
      discoveryDifficulty:
        PLAYER_DETECTION_DIFFICULTY * PLAYER_TRAVEL_MODES[player.travelMode].detection,
    };
  }
  return actors;
}

/**
 * К игроку применяем его текущую репутацию. Для двух NPC важен порядок в матрице
 * отношений — берём строку наблюдателя и столбец цели.
 */
export function resolveActorRelation(
  observer: RegionActor,
  target: RegionActor,
  playerReputation: number,
): number {
  if (target.id === PLAYER_REGION_ACTOR_ID) return playerReputation;
  // Initial-валидатор проверяет полноту матрицы для всех размещённых мобильных фракций.
  return FACTION_RELATIONS[observer.faction][target.faction];
}
