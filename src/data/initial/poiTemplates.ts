/**
 * Общие правила для экземпляров POI. Например, каждое место битвы получает
 * отсюда срок жизни и сложность разведки. Где и когда оно появится и какие
 * уровни унаследует, решает systems/region/battlefield.ts при завершении боя.
 */
import { ESCORT_FIXTURE_ENABLED, ESCORT_TEMPLATES } from '@/data/initial/fixtures/escort.fixture';
import type { PoiTemplateMap } from '@/types/poiContent.types';

import { FIXTURE_POI_TEMPLATES } from './fixtures/poiTemplates.fixture';

/**
 * Шаблон выбирается по templateId. Для проверки сопровождения подменяем только
 * шаблоны участвующих в ней групп. Стартовая расстановка выбирается в pois.ts.
 */
export const POI_TEMPLATES: PoiTemplateMap = {
  ...FIXTURE_POI_TEMPLATES,
  ...(ESCORT_FIXTURE_ENABLED && ESCORT_TEMPLATES),
  battlefield: {
    category: 'resourceSite',
    medallionSize: 'small',
    details: { discoveryDifficulty: 20, lifetimeDaysLeft: 2 },
  },
};
