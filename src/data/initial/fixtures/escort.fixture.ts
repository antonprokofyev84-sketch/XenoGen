import { FIXTURE_POI_TEMPLATES } from '@/data/initial/fixtures/poiTemplates.fixture';
import { FIXTURE_POIS_BY_CELL } from '@/data/initial/fixtures/pois.fixture';
import { VALLEY_SOUTH_GATE } from '@/data/initial/fixtures/regions.fixture';
import type { InitialPoi, PoiTemplateMap } from '@/types/poiContent.types';

/** Полная расстановка для регрессии доступна вручную через npm run dev -- --mode fixtures. */
export const ESCORT_FIXTURE_ENABLED = !['fixtures', 'test'].includes(import.meta.env.MODE);
/** В режиме escort остаётся короткий сценарий засады. */
const tradeRoute = ESCORT_FIXTURE_ENABLED && import.meta.env.MODE !== 'escort';
const northPost = { x: 810, y: 460 };

export const ESCORT_TEMPLATES = {
  fixtureCaravan: {
    ...FIXTURE_POI_TEMPLATES.fixtureCaravan,
    movement: tradeRoute
      ? ({ behavior: 'tradeRoute', stopCandidates: ['fixtureFarm', 'fixtureHarbor'] } as const)
      : FIXTURE_POI_TEMPLATES.fixtureCaravan.movement,
    regionLevelOverrides: { techLevel: 0, threat: 0, prosperity: 9 },
  },
  fixtureAggressiveGroup: {
    ...FIXTURE_POI_TEMPLATES.fixtureAggressiveGroup,
    movement: tradeRoute
      ? ({
          behavior: 'patrol',
          anchor: { type: 'point', position: northPost },
          radius: 180,
        } as const)
      : FIXTURE_POI_TEMPLATES.fixtureAggressiveGroup.movement,
  },
  fixturePatrol: {
    ...FIXTURE_POI_TEMPLATES.fixturePatrol,
    movement: {
      behavior: 'escort' as const,
      escortTargetId: 'fixtureCaravan',
      followDistance: tradeRoute ? 74 : 50,
    },
  },
} satisfies PoiTemplateMap;

const landmarks = new Set(['fixtureHub', 'fixturePlayerBase', 'fixtureHarbor']);
if (tradeRoute) {
  landmarks.add('fixtureFarm');
  landmarks.add('fixtureDogDen');
}
// Базовая расстановка всегда содержит стартовую клетку с таверной.
const locations = FIXTURE_POIS_BY_CELL['0-0']!.filter(
  ({ id, parentId }) => landmarks.has(id) || parentId === 'fixtureHub',
);

export const ESCORT_PLACEMENTS: readonly InitialPoi[] = [
  ...locations,
  {
    id: 'fixtureCaravan',
    templateId: 'fixtureCaravan',
    parentId: '0-0',
    regionPosition: tradeRoute ? VALLEY_SOUTH_GATE : { x: 960, y: 560 },
    details: { discoveryState: 'revealed' },
  },
  {
    id: 'fixturePatrol',
    templateId: 'fixturePatrol',
    parentId: '0-0',
    regionPosition: tradeRoute
      ? { x: VALLEY_SOUTH_GATE.x - 60, y: VALLEY_SOUTH_GATE.y - 50 }
      : { x: 1020, y: 520 },
    details: { discoveryState: 'revealed', faction: 'independents' },
  },
  {
    id: 'fixtureHiredGuard',
    templateId: 'fixturePatrol',
    parentId: '0-0',
    regionPosition: tradeRoute
      ? { x: VALLEY_SOUTH_GATE.x + 60, y: VALLEY_SOUTH_GATE.y + 50 }
      : { x: 900, y: 600 },
    // В засаде оставляем фиксированного перехватчика для воспроизводимости сценария.
    ...(tradeRoute
      ? {
          mercenaryFactions: ['mercenarys', 'mercenaryGuards'],
          details: { discoveryState: 'revealed' },
        }
      : { details: { discoveryState: 'revealed', faction: 'mercenarys' } }),
  },
  {
    id: 'fixtureAggressiveGroup',
    templateId: 'fixtureAggressiveGroup',
    parentId: '0-0',
    regionPosition: tradeRoute ? northPost : { x: 810, y: 560 },
    details: { discoveryState: 'revealed' },
  },
];
