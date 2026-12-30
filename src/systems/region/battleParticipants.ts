import type { PoiId } from '@/types/ids.types';
import type {
  MobileRegionPoi,
  RegionBattleContact,
  RegionBattleLosses,
  RegionBattleParticipant,
  RegionPoi,
  RegionPoiSnapshot,
  ResolvedRegionLevels,
} from '@/types/region.types';

/** Исходная пара уже упорядочена. Кодирование массива различает ID с любыми разделителями. */
export function battleKey({ pair }: RegionBattleContact): string {
  return JSON.stringify(pair);
}

/** Запоминает численность на момент вступления. У подкреплений она своя даже в середине боя. */
export function createParticipant(poiId: PoiId, poi: RegionPoi): RegionBattleParticipant {
  // В состав стороны включаются только мобильные POI.
  return { poiId, initialHeadcount: poi.group!.headcount };
}

export function combatPoi(
  pois: RegionPoiSnapshot['pois'],
  { poiId }: Pick<RegionBattleParticipant, 'poiId'>,
) {
  // Обе стороны содержат только мобильные POI, выбывшие сразу исключаются из состава.
  return pois[poiId] as MobileRegionPoi;
}

/** Запоминает уровни отряда и сколько его бойцов погибло с момента вступления в бой. */
export function battleLosses(
  { initialHeadcount }: RegionBattleParticipant,
  headcount: number,
  { techLevel, prosperity, threat }: ResolvedRegionLevels,
): RegionBattleLosses {
  return { lost: initialHeadcount - headcount, techLevel, prosperity, threat };
}
