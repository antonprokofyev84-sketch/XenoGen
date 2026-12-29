import type { CombatUnit } from './combat.types';
import type { CellId } from './ids.types';
import type { RegionPoint } from './region.types';

export interface InitialPartyPosition {
  cellId: CellId;
  position: RegionPoint;
}

export type Captive = Pick<
  CombatUnit,
  'id' | 'templateId' | 'level' | 'faction' | 'appearanceVariation' | 'rarity'
>;
