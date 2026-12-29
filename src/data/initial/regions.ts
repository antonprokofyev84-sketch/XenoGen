/**
 * Карты, доступные для обзора и путешествий, по ID клетки. Здесь ищут размеры
 * карты, фон и выходы. Координаты партии принадлежат самой партии.
 */
import type { RegionMapDefinitionMap } from '@/types/region.types';

import { FIXTURE_REGION_MAPS } from './fixtures/regions.fixture';

export const REGION_MAP_DEFINITIONS: RegionMapDefinitionMap = { ...FIXTURE_REGION_MAPS };
