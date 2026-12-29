/**
 * Карта и фоновый расчёт ведут один снимок региона. При синхронизации мир
 * получает состояние на конец интервала и накопленные за него события.
 * Дневные эффекты и переходы между экранами выполняются уже после записи.
 */
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { poiDraft } from '@/state/gameSlices/poi';
import type { StoreState } from '@/state/useGameState';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { isBattleParticipant } from '@/systems/region/groupBattle';
import { isResting } from '@/systems/region/playerCommands';
import { createRegionPoiSnapshot } from '@/systems/region/snapshot';
import { createPoiNode, linkPoi } from '@/systems/world/initialWorldFactory';
import type { PoiId } from '@/types/ids.types';
import type { RegionPoi, RegionPoiSnapshot, RegionRuntime } from '@/types/region.types';
import type { CellNode, MobilePoiInstance, NonCellPoiNode } from '@/types/worldNode.types';

/**
 * Превращает созданное на карте место (например, поле битвы) в дочерний POI клетки.
 * Сохраняет выданный картой ID, чтобы ссылки на место пережили следующую загрузку карты.
 */
function insertRegionPlaceDraft(state: StoreState, cell: CellNode, id: PoiId, place: RegionPoi) {
  // Место попадает в мир до дневного тика. Срок уменьшается вместе с остальными POI.
  const {
    templateId,
    position,
    discoveryState,
    discoveryDifficulty,
    lifetimeDaysLeft,
    regionLevelOverrides,
  } = place;
  const node = createPoiNode(
    {
      id,
      parentId: cell.id,
      templateId,
      regionPosition: position,
      details: { discoveryState, discoveryDifficulty, lifetimeDaysLeft },
    },
    cell,
    POI_TEMPLATES[templateId],
  );
  if (regionLevelOverrides) node.regionLevelOverrides = { ...regionLevelOverrides };
  state.poiSlice.pois[id] = node;
  linkPoi(state.poiSlice.pois, node);
}

/** Уровни, фракция и предел пополнения задаются при создании экземпляра. */
function updateRegionPoi(poi: NonCellPoiNode, update: RegionPoi) {
  if (poi.regionPosition?.x !== update.position.x || poi.regionPosition.y !== update.position.y)
    poi.regionPosition = { ...update.position };
  poi.details.discoveryState = update.discoveryState;
  if (!update.group) return;
  // В снимке группа существует только у мобильного экземпляра мира.
  const { group, population } = poi as MobilePoiInstance;
  population.headcount = update.group.headcount;
  group.stamina = update.group.stamina;
  // Следующие шаги карты могут менять память и маршрут. В сторе оставляем независимые копии.
  group.awareness = structuredClone(update.group.awareness);
  group.longTermGoal = structuredClone(update.group.longTermGoal);
}

/**
 * Сначала переносим состояние выживших, чтобы при удалении соседних POI
 * отряды меняли задания уже с учётом перемещения и потерь.
 */
export function applyRegionSnapshotDraft(state: StoreState, snapshot: RegionPoiSnapshot) {
  const cell = state.poiSlice.pois[snapshot.cellId] as CellNode;
  // И активная карта, и пересчёт берут снимок уже запущенного региона.
  const region = state.world.regions[cell.id]!;
  region.nextDynamicPoiSequence = snapshot.nextDynamicPoiSequence;
  region.lastSimulatedTime = Math.round(snapshot.currentTime);
  region.activeBattles = structuredClone(snapshot.activeBattles);
  for (const [id, update] of Object.entries(snapshot.pois)) {
    const poi = state.poiSlice.pois[id] as NonCellPoiNode | undefined;
    if (poi) updateRegionPoi(poi, update);
    else insertRegionPlaceDraft(state, cell, id, update);
  }

  // Снимок может содержать лишь часть дерева. Удаляем только по явному событию.
  const { departedPoiIds, defeatedPoiIds } = snapshot;
  for (const id of departedPoiIds) poiDraft.markPoiForRemoval(state, id);
  for (const id of defeatedPoiIds) poiDraft.markPoiForRemoval(state, id);
  if (departedPoiIds.length || defeatedPoiIds.length) poiDraft.sweepPendingRemovals(state);
  return region;
}

/**
 * Доводит отряды и бои закрытой карты до текущего времени мира. Вызывается перед
 * полуночными событиями, изменением поведения собеседника и возвращением на карту.
 * heldPoiId удерживает отряд, с которым сейчас взаимодействует игрок.
 */
export function catchUpRegionDraft(state: StoreState, cellId: string, heldPoiId?: PoiId): void {
  // Вызывается для уже запущенного региона.
  const region = state.world.regions[cellId]!;
  const minutes = (state.world.currentTime - region.lastSimulatedTime) / 60_000;
  if (minutes <= 0) return;
  // lastSimulatedTime сдвигается после каждого расчёта. Начало отсутствия сохраняем,
  // иначе в каждую полночь заново запускались бы первые сутки точного расчёта.
  region.backgroundSince ??= region.lastSimulatedTime;
  const snapshot = createRegionPoiSnapshot(state, cellId);
  catchUpGroups(snapshot, minutes, heldPoiId, region.backgroundSince);
  applyRegionSnapshotDraft(state, snapshot);
}

/** За время отсутствия или дневного тика цель могла исчезнуть, а срок отдыха пройти. */
export function reconcileRegionOrders(state: StoreState, region: RegionRuntime): void {
  const activity = state.party.regionActivity;
  if (activity?.type === 'poi') {
    const target = state.poiSlice.pois[activity.poiId] as NonCellPoiNode | undefined;
    if (!target || target.pendingRemoval || isBattleParticipant(region.activeBattles, target.id))
      state.party.regionActivity = null;
  } else if (isResting(activity) && Math.round(activity.until) <= state.world.currentTime) {
    state.party.regionActivity = { type: 'idle' };
  }
}

/**
 * Завершает фоновый расчёт перед открытием карты. Следующий уход игрока начнёт
 * новый период отсутствия, даже если на этот раз пересчитывать было нечего.
 */
export function prepareRegionDraft(state: StoreState, cellId: string, heldPoiId?: PoiId): void {
  catchUpRegionDraft(state, cellId, heldPoiId);
  // Мир создаёт запись региона до первого открытия карты.
  const region = state.world.regions[cellId]!;
  delete region.backgroundSince;
  reconcileRegionOrders(state, region);
}
