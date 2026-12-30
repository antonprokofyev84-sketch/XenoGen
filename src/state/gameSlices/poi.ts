/**
 * Хранит клетки, места и отряды в общем дереве poiSlice.pois. За удаление любого
 * узла отвечает этот модуль. Например, после гибели отряда на карте здесь нужно
 * очистить его связи с миром и сохранить выход для партии, если она ещё внутри.
 */
import { INITIAL_CELLS } from '@/data/initial/cells';
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { INITIAL_POIS_BY_CELL } from '@/data/initial/pois';
import type { StoreState } from '@/state/useGameState';
import { clearPoiOccupancy } from '@/systems/npc/slotOccupancy';
import { reviewAfterWithdrawals, withdrawBattleGroup } from '@/systems/region/groupBattle';
import { runPoiDayPass } from '@/systems/world/dayPass';
import { createInitialWorld } from '@/systems/world/initialWorldFactory';
import { collectAncestorIds, getChildPoiIds, markPoiForRemoval } from '@/systems/world/worldTree';
import type { RegionBattle } from '@/types/region.types';
import type { CellNode, NonCellPoiNode, WorldNode } from '@/types/worldNode.types';
import { isCellNode, isNonCellNode } from '@/types/worldNode.types';
import { diffCalendarDays } from '@/utils/diffCalendarDays';

import type { GameSlice } from '../types';

/** parentId ведёт к родителю, childPoiIds перечисляет его непосредственных детей. */
export interface PoiSlice {
  pois: Record<string, WorldNode>;
}

function findPoi(state: StoreState, id: string | null | undefined): WorldNode | null {
  if (!id) return null;
  return state.poiSlice.pois[id] ?? null;
}

export const poiSelectors = {
  selectSelectedPoi: (state: StoreState) => findPoi(state, state.party.currentPartyPosition),

  selectPoiById: (id: string | null | undefined) => (state: StoreState) => findPoi(state, id),

  selectCellById:
    (id: string | null | undefined) =>
    (state: StoreState): CellNode | null => {
      const poi = findPoi(state, id);
      return poi && isCellNode(poi) ? poi : null;
    },

  selectNonCellById:
    (id: string | null | undefined) =>
    (state: StoreState): NonCellPoiNode | null => {
      const poi = findPoi(state, id);
      return poi && isNonCellNode(poi) ? poi : null;
    },

  selectParentPoi: (id: string) => (state: StoreState) =>
    findPoi(state, state.poiSlice.pois[id]?.parentId),

  selectParentCellId: (id: string) => (state: StoreState) =>
    state.poiSlice.pois[id]?.rootCellId ?? null,

  selectParentCellPoi: (id: string) => (state: StoreState) =>
    findPoi(state, state.poiSlice.pois[id]?.rootCellId),

  selectChildrenOfPoi: (id: string) => (state: StoreState) => {
    const { pois } = state.poiSlice;
    return getChildPoiIds(pois, id)
      .map((childId) => pois[childId])
      .filter(Boolean);
  },

  selectDiscoveredChildrenOfPoi: (id: string) => (state: StoreState) =>
    poiSelectors
      .selectChildrenOfPoi(id)(state)
      .filter(
        (poi): poi is NonCellPoiNode =>
          isNonCellNode(poi) && poi.details.discoveryState !== 'hidden' && !poi.pendingRemoval,
      ),
};

/**
 * До удаления узла очищает контейнеры, размещение NPC и охрану. Если отряд выбыл
 * посреди боя, оставшиеся участники и идущая к ним помощь должны это учесть.
 */
const clearPoiDependenciesDraft = (state: StoreState, node: NonCellPoiNode) => {
  const poiId = node.id;
  // Родитель ещё в дереве, даже если его тоже удаляем в этом проходе.
  const parent = state.poiSlice.pois[node.parentId];
  parent.childPoiIds = parent.childPoiIds.filter((id) => id !== poiId);
  delete state.inventory.containers[poiId];
  clearPoiOccupancy(state.occupancySlice, poiId);
  delete state.guardSlice.guardsByPoiId[poiId];
  // Дневной эффект может удалить участника между боевыми тиками.
  const region = state.world.regions[node.rootCellId];
  if (region && node.group) {
    return withdrawBattleGroup(
      region.activeBattles,
      poiId,
      node.population.headcount,
      node.regionLevelOverrides,
    );
  }
};

/**
 * Обновляет счётчики посещения при выходе из POI.
 * `visitedTimes` увеличивается не чаще одного раза за календарный день.
 */
const processCurrentPoiExitDraft = (state: StoreState) => {
  const currentPoi = state.poiSlice.pois[state.party.currentPartyPosition];

  const { lastTimeVisited } = currentPoi.details;
  const isFirstVisitToday =
    lastTimeVisited === null || diffCalendarDays(lastTimeVisited, state.world.currentTime) > 0;

  if (isFirstVisitToday) {
    currentPoi.details.visitedTimes += 1;
  }

  currentPoi.details.lastTimeVisited = state.world.currentTime;
};

/**
 * Удаляет все помеченные узлы, кроме текущего места партии и пути к нему.
 * Сначала снимает связи, пока доступны данные каждого узла, затем удаляет сами записи.
 */
const sweepPendingRemovalsDraft = (state: StoreState): void => {
  const { pois } = state.poiSlice;
  const partyPoiId = state.party.currentPartyPosition;
  // Сохраняем занятое место вместе с путём, по которому партия сможет выйти.
  const protectedIds = new Set([partyPoiId, ...collectAncestorIds(pois, partyPoiId)]);
  const marked = Object.values(pois).filter(
    (node): node is NonCellPoiNode =>
      isNonCellNode(node) && node.pendingRemoval === true && !protectedIds.has(node.id),
  );

  const changed = new Map<string, Set<RegionBattle>>();
  for (const node of marked) {
    const battle = clearPoiDependenciesDraft(state, node);
    if (battle) {
      const battles = changed.get(node.rootCellId);
      if (battles) battles.add(battle);
      else changed.set(node.rootCellId, new Set([battle]));
    }
  }

  // Учитываем все одновременные удаления. Дерево и снимок карты сверяют те же мотивы.
  for (const [cellId, battles] of changed) {
    const cell = pois[cellId];
    const children = Object.fromEntries(
      cell.childPoiIds.map((id) => [id, pois[id] as NonCellPoiNode]),
    );
    // Изменённый бой принадлежит региону, найденному в clearPoiDependenciesDraft.
    const { activeBattles } = state.world.regions[cellId]!;
    reviewAfterWithdrawals(children, activeBattles, battles);
  }

  for (const node of marked) delete pois[node.id];
};

/** Draft-операции для систем, работающих внутри одного `set`. */
const initializeWorldDraft = (state: StoreState): void => {
  state.poiSlice.pois = createInitialWorld(INITIAL_CELLS, INITIAL_POIS_BY_CELL, POI_TEMPLATES);
};

export const poiDraft = {
  initializeWorld: initializeWorldDraft,
  markPoiForRemoval: (state: StoreState, poiId: string) =>
    markPoiForRemoval(state.poiSlice.pois, poiId, state.world.currentTime),
  processCurrentPoiExit: processCurrentPoiExitDraft,
  runDayPass: (state: StoreState) =>
    runPoiDayPass(state.poiSlice.pois, POI_TEMPLATES, state.world.currentTime, state.world.regions),
  sweepPendingRemovals: sweepPendingRemovalsDraft,
};

export const createPoiSlice: GameSlice<PoiSlice> = () => ({
  pois: {},
});
