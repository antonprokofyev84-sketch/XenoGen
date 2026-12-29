/**
 * Готовит названия, статус входа и видимые уровни для панелей локации и карты.
 * Уровни региона доступны после посещения или пока партия находится в нём.
 * Для конкретного места дополнительно учитываются его собственные параметры.
 */
import { FRAME_DEFINITIONS } from '@/data/initial/frames';
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import textData from '@/locales/en';
import type { StoreState } from '@/state/useGameState';
import { t } from '@/systems/text/i18n';
import { resolveText } from '@/systems/text/resolveText';
import type { PoiDiscoveryState, ResolvedRegionLevels } from '@/types/region.types';
import type { CellNode } from '@/types/worldNode.types';
import { isCellNode } from '@/types/worldNode.types';

import { resolvePoiEntryBlock } from './poiEntry';
import type { PoiEntryBlockReason } from './poiEntry';
import { resolveCellRegionLevels, resolvePoiRegionLevels } from './regionLevels';

export interface LocationPresentation {
  title: string;
  parentTitle?: string;
  status: string;
  regionLevels?: ResolvedRegionLevels;
}

type LocationState = Pick<StoreState, 'poiSlice' | 'world'> & {
  party: Pick<StoreState['party'], 'currentPartyPosition'>;
};
export const POI_ENTRY_BLOCK_LABELS: Readonly<Record<PoiEntryBlockReason, string>> =
  textData.worldUi.entryBlocks;

/** Единое название места для навигации, панели сцены и заголовка локации. */
export function resolvePoiDisplayName(templateId: string): string {
  return resolveText(
    FRAME_DEFINITIONS[templateId]?.title ??
      textData.poi[templateId as keyof typeof textData.poi]?.name ??
      templateId,
  );
}

/** До опознания различим только силуэт места или отряда. */
export function resolveRegionPoiName(
  templateId: string,
  discoveryState: PoiDiscoveryState,
): string {
  if (discoveryState === 'revealed') return resolvePoiDisplayName(templateId);
  if (discoveryState === 'unknown' && POI_TEMPLATES[templateId]?.movement)
    return t('regionMap.unknownParty');
  return t('regionMap.unknownPoi');
}

export function resolveWorldNodeTitle(state: Pick<StoreState, 'poiSlice'>, id: string): string {
  const node = state.poiSlice.pois[id];
  if (!node) return id;
  if (isCellNode(node))
    return `${textData.mapCellTypes[node.details.terrain]} (${node.details.col}, ${node.details.row})`;
  return resolvePoiDisplayName(node.templateId);
}

function knownRegion(state: LocationState, cellId: string): CellNode | undefined {
  const cell = state.poiSlice.pois[cellId];
  if (!cell || !isCellNode(cell)) return;
  // Посещение записывается при выходе, но текущая клетка уже известна.
  const current = state.poiSlice.pois[state.party.currentPartyPosition];
  if (current?.rootCellId === cell.id || cell.details.visitedTimes > 0) return cell;
}

export function resolveLocationPresentation(
  state: LocationState,
  id: string,
): LocationPresentation {
  const node = state.poiSlice.pois[id];
  if (!node)
    return { title: textData.worldUi.unknownLocation, status: textData.worldUi.noInformation };
  const cell = knownRegion(state, node.rootCellId);
  if (isCellNode(node))
    return {
      title: resolveWorldNodeTitle(state, id),
      status: textData.worldUi.region,
      regionLevels: cell ? resolveCellRegionLevels(node.details.regionParameters) : undefined,
    };
  const block = resolvePoiEntryBlock(state, id);
  let status = textData.worldUi.open;
  if (node.pendingRemoval) {
    status = textData.worldUi.pendingRemoval;
  } else if (block) {
    status = POI_ENTRY_BLOCK_LABELS[block];
  }
  return {
    title: resolveWorldNodeTitle(state, id),
    parentTitle: resolveWorldNodeTitle(state, node.parentId),
    status,
    regionLevels: cell
      ? resolvePoiRegionLevels(cell, POI_TEMPLATES[node.templateId] ?? {}, node)
      : undefined,
  };
}
