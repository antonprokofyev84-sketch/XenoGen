import valleyBackground from '@/assets/images/Mountain Valley to Coastal Harbor Map.png';
import type { RegionMapDefinitionMap } from '@/types/region.types';

export const VALLEY_SOUTH_GATE = { x: 300, y: 1400 };
export const VALLEY_EAST_GATE = { x: 1500, y: 400 };

/** Техническая карта для маршрута через fixtureHub; фон декоративный. */
export const FIXTURE_REGION_MAPS: RegionMapDefinitionMap = {
  '0-0': {
    size: { width: 1600, height: 1600 },
    background: valleyBackground,
    startPosition: { x: 688, y: 832 },
    exits: [VALLEY_SOUTH_GATE, VALLEY_EAST_GATE],
  },
};
