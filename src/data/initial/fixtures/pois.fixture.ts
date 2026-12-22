import type { InitialPoisByCell } from '@/types/poiContent.types';

import { LANDMARK_PLACEMENTS } from './regionLandmarks.fixture';

/**
 * Технические фикстуры размещения POI.
 *
 * Дерево `0-0` покрывает: обнаруженный и скрытый дочерний POI, открытый и
 * закрытый по расписанию, временный со сроком жизни и POI с запрещённым
 * входом. Клетка `1-0` содержит POI с дневными эффектами.
 */
export const FIXTURE_POIS_BY_CELL: InitialPoisByCell = {
  '0-0': [
    {
      id: 'fixtureHub',
      templateId: 'fixtureHub',
      parentId: '0-0',
      regionPosition: { x: 1136, y: 1104 },
      details: {
        discoveryState: 'revealed',
      },
    },

    {
      id: 'fixtureOpenSite',
      templateId: 'fixtureOpenSite',
      parentId: 'fixtureHub',
      details: {
        discoveryState: 'revealed',
      },
    },

    {
      id: 'fixtureRegionCache',
      templateId: 'fixtureRegionCache',
      parentId: '0-0',
      regionPosition: { x: 400, y: 832 },
      details: {},
    },
    {
      id: 'fixtureCaravan',
      templateId: 'fixtureCaravan',
      parentId: '0-0',
      regionPosition: { x: 960, y: 560 },
      details: { discoveryState: 'unknown' },
    },
    {
      id: 'fixturePatrol',
      templateId: 'fixturePatrol',
      parentId: '0-0',
      // Начальное совпадение с hub проверяет выбор группы поверх места на стартовой паузе.
      regionPosition: { x: 1136, y: 1104 },
      details: { discoveryState: 'revealed' },
    },
    {
      id: 'fixtureRegionWorkshop',
      templateId: 'fixtureRegionWorkshop',
      parentId: '0-0',
      regionPosition: { x: 320, y: 656 },
      details: { discoveryState: 'unknown' },
    },
    {
      id: 'fixtureAggressiveGroup',
      templateId: 'fixtureAggressiveGroup',
      parentId: '0-0',
      regionPosition: { x: 488, y: 832 },
      details: { discoveryState: 'revealed' },
    },
    {
      id: 'fixtureCowardlyGroup',
      templateId: 'fixtureCowardlyGroup',
      parentId: '0-0',
      regionPosition: { x: 888, y: 832 },
      details: { discoveryState: 'revealed' },
    },
    {
      id: 'fixtureStealthGroup',
      templateId: 'fixtureStealthGroup',
      parentId: '0-0',
      regionPosition: { x: 1200, y: 280 },
      details: { discoveryState: 'unknown' },
    },

    {
      id: 'fixtureClosedSite',
      templateId: 'fixtureClosedSite',
      parentId: 'fixtureHub',
      details: {
        discoveryState: 'revealed',
      },
    },

    {
      // Вложенное помещение остаётся hidden: региональная разведка его не проверяет.
      id: 'fixtureHiddenSite',
      templateId: 'fixtureHiddenSite',
      parentId: 'fixtureHub',
      details: {},
    },

    {
      id: 'fixtureTempSite',
      templateId: 'fixtureTempSite',
      parentId: 'fixtureHub',
      details: {
        discoveryState: 'revealed',
        lifetimeDaysLeft: 2,
      },
    },

    {
      id: 'fixtureBlockedSite',
      templateId: 'fixtureBlockedSite',
      parentId: 'fixtureHub',
      details: {
        discoveryState: 'revealed',
        isEntryDisabled: true,
      },
    },

    ...LANDMARK_PLACEMENTS,
  ],

  '1-0': [
    {
      id: 'fixtureDecaySite',
      templateId: 'fixtureDecaySite',
      parentId: '1-0',
      details: {
        discoveryState: 'revealed',
      },
    },
  ],
};
