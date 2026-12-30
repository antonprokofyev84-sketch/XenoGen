/**
 * Добавляет новое место прямо в рабочую копию региона, например после боя NPC.
 * Разведка и движение сразу видят его. Запись в poiSlice.pois и связь с клеткой
 * появятся при вызове applyRegionSnapshotDraft из systems/world/regionSimulation.ts.
 */
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { REGION_POI_ID_PREFIX } from '@/data/region.rules';
import { normalizePoiDetails } from '@/systems/world/initialWorldFactory';
import { isPoiOpenAt } from '@/systems/world/poiSchedule';
import type { CellId, PoiId } from '@/types/ids.types';
import type { RegionPoi, RegionPoiSnapshot } from '@/types/region.types';
import { resolveTimeOfDay } from '@/utils/timeOfDay';

type RegionPlaceInput = Pick<RegionPoi, 'templateId' | 'position' | 'regionLevelOverrides'> &
  Partial<Pick<RegionPoi, 'discoveryState' | 'discoveryDifficulty' | 'lifetimeDaysLeft'>>;

/**
 * Выдаёт ID и сдвигает счётчик клетки. Этот же счётчик расходуют базы при отправке отрядов,
 * поэтому ночной патруль и поле боя, возникшее перед полуночью, получат разные ID.
 */
export function nextRegionPoiId(
  cellId: CellId,
  region: Pick<RegionPoiSnapshot, 'nextDynamicPoiSequence'>,
): PoiId {
  return `${REGION_POI_ID_PREFIX}${cellId}:${region.nextDynamicPoiSequence++}`;
}

/** Создаёт статичное место в снимке. Передача в мир происходит при синхронизации. */
export function createRegionPlace(snapshot: RegionPoiSnapshot, place: RegionPlaceInput): PoiId {
  const { templateId, position, regionLevelOverrides, ...details } = place;
  const template = POI_TEMPLATES[templateId];
  const { discoveryState, discoveryDifficulty, lifetimeDaysLeft } = normalizePoiDetails(
    details,
    template,
  );
  const id = nextRegionPoiId(snapshot.cellId, snapshot);
  snapshot.pois[id] = {
    templateId,
    position: { ...position },
    discoveryState,
    discoveryDifficulty,
    lifetimeDaysLeft,
    regionLevelOverrides: regionLevelOverrides && { ...regionLevelOverrides },
    entryBlock: isPoiOpenAt(template, resolveTimeOfDay(snapshot.currentTime))
      ? undefined
      : 'closed',
  };
  return id;
}
