import type { PoiSchedule, PoiTemplateMap } from '@/types/poiContent.types';

import { groupEncounterInterceptorIds } from './groupEncounters.fixture';
import { LANDMARK_TEMPLATES } from './regionLandmarks.fixture';

// После погони или бегства следующая точка патруля снова лежит внутри карты.
const REGION_PATROL = {
  behavior: 'patrol',
  anchor: { type: 'point', position: { x: 800, y: 800 } },
  radius: 700,
} as const;

/**
 * Технические фикстуры POI templates.
 *
 * Покрывают: расписание открытия и закрытия, slots всех трёх групп, несколько
 * кандидатов с `chance`, региональные override и modifier, дневные эффекты,
 * базовые actions и interceptors места.
 */

const ALWAYS_OPEN: PoiSchedule = {
  late_night: 'open',
  early_morning: 'open',
  morning: 'open',
  afternoon: 'open',
  evening: 'open',
  night: 'open',
};

const DAYTIME_ONLY: PoiSchedule = {
  late_night: 'closed',
  early_morning: 'closed',
  morning: 'open',
  afternoon: 'open',
  evening: 'open',
  night: 'closed',
};

export const FIXTURE_POI_TEMPLATES = {
  ...LANDMARK_TEMPLATES,
  fixtureDogDen: {
    ...LANDMARK_TEMPLATES.fixtureDogDen,
    population: {
      headcount: 10,
      maxHeadcount: 15,
      nightlyRecovery: 1,
      minGarrison: 5,
      maxGroups: 3,
    },
    onDayPass: [
      {
        chance: 0.6,
        effects: [{ type: 'spawnGroup', templateId: 'wildDogs', headcount: { min: 2, max: 5 } }],
      },
    ],
    actionIds: ['fixtureDogDen:fight', 'fixture:leaveSite'],
  },
  wildDogs: {
    archetypeId: 'wildDogs',
    details: { faction: 'beasts', lifetimeDaysLeft: null },
    population: {},
    movement: { behavior: 'patrol', anchor: { type: 'source' }, radius: 200 },
    detection: true,
    interceptorIds: groupEncounterInterceptorIds('wildDogs'),
    actionIds: ['wildDogs:fight', 'fixture:partWays'],
  },

  /** Центральное место: slots всех групп, базовые actions и interceptors. */
  fixtureHub: {
    category: 'service',
    medallionSize: 'large',
    details: {
      faction: 'independents',
    },

    schedule: ALWAYS_OPEN,

    actionIds: ['fixture:lookAround', 'fixture:restAtHub', 'fixture:openTrade'],

    // `fixture:hubEvent` намеренно приходит только от квестовой стадии:
    // один Interceptor не должен поступать в контекст из двух источников.
    interceptorIds: ['fixture:hubSilentMark'],

    npcSlots: {
      work: [
        {
          id: 'keeper',
          role: 'Innkeeper',
          candidateNpcIds: ['fixtureKeeper'],
          actionIds: ['fixture:buyDrink'],
          interceptorIds: ['fixture:keeperShiftGreeting'],
        },
      ],

      freeTime: [
        {
          id: 'visitor',
          role: 'Visitor',
          candidateNpcIds: ['fixtureVisitorA', 'fixtureVisitorB', 'fixtureStranger'],
          chance: 0.7,
        },
      ],

      home: [
        {
          id: 'resident',
          role: 'Resident',
          candidateNpcIds: ['fixtureResident'],
          actionIds: ['fixture:chatWithVisitor'],
        },
      ],
    },

    regionLevelModifiers: {
      prosperity: 1,
    },
  },

  /** Открытый дочерний POI: обычная parent/child навигация. */
  fixtureOpenSite: {
    schedule: ALWAYS_OPEN,
    actionIds: ['fixture:lookAround', 'fixture:leaveSite'],
  },

  /** Закрыт по расписанию часть суток: переход остаётся видимым, но disabled. */
  fixtureClosedSite: {
    schedule: DAYTIME_ONLY,
    actionIds: ['fixture:lookAround', 'fixture:leaveSite'],
  },

  /** Скрытое вложенное помещение; не участвует в региональной разведке. */
  fixtureHiddenSite: {
    details: {
      discoveryDifficulty: 40,
    },
    actionIds: ['fixture:lookAround', 'fixture:leaveSite'],
  },

  fixtureRegionCache: {
    category: 'resourceSite',
    mapEffect: { type: 'smoke', visibility: 'always' },
    medallionSize: 'small',
    details: { discoveryDifficulty: 40 },
    actionIds: ['fixture:leaveSite'],
  },
  fixtureCaravan: {
    assistance: 0,
    interceptorIds: groupEncounterInterceptorIds('fixtureCaravan'),
    details: { faction: 'independents' },
    archetypeId: 'caravan',
    population: { headcount: 1 },
    movement: { behavior: 'wander' },
    detection: true,
    reactionProfileId: 'cautious',
    actionIds: ['fixture:groupTalk', 'fixtureCaravan:fight', 'fixture:partWays'],
  },
  fixturePatrol: {
    interceptorIds: groupEncounterInterceptorIds('fixturePatrol'),
    details: { faction: 'raiders' },
    archetypeId: 'patrol',
    population: { headcount: 2 },
    movement: {
      behavior: 'patrol',
      anchor: { type: 'poi', poiId: 'fixtureHub' },
      radius: 220,
    },
    detection: true,
    actionIds: ['fixture:groupTalk', 'fixturePatrol:fight', 'fixture:partWays'],
  },
  fixtureAggressiveGroup: {
    interceptorIds: groupEncounterInterceptorIds('fixtureAggressiveGroup'),
    details: { faction: 'raiders' },
    archetypeId: 'fixtureAggressive',
    population: { headcount: 3 },
    movement: REGION_PATROL,
    detection: true,
    reactionProfileId: 'fixtureAggressive',
    actionIds: ['fixture:groupTalk', 'fixtureAggressiveGroup:fight', 'fixture:partWays'],
  },
  fixtureCowardlyGroup: {
    interceptorIds: groupEncounterInterceptorIds('fixtureCowardlyGroup'),
    details: { faction: 'scavengers' },
    archetypeId: 'fixtureCowardly',
    population: { headcount: 1 },
    movement: REGION_PATROL,
    detection: true,
    reactionProfileId: 'fixtureCowardly',
    actionIds: ['fixture:groupTalk', 'fixtureCowardlyGroup:fight', 'fixture:partWays'],
  },
  // Отдельный сценарий высокой скрытности, не баланс обычного каравана.
  fixtureStealthGroup: {
    interceptorIds: groupEncounterInterceptorIds('fixtureStealthGroup'),
    details: { faction: 'independents' },
    archetypeId: 'fixtureStealth',
    population: { headcount: 1 },
    movement: { behavior: 'stationary' },
    actionIds: ['fixture:groupTalk', 'fixtureStealthGroup:fight', 'fixture:partWays'],
  },
  fixtureRegionWorkshop: {
    category: 'facility',
    mapEffect: { type: 'smoke', visibility: 'always' },
    details: { discoveryDifficulty: 100 },
    schedule: DAYTIME_ONLY,
    actionIds: ['fixture:leaveSite'],
  },

  /** Временный POI: исчезает по истечении срока жизни. */
  fixtureTempSite: {
    actionIds: ['fixture:lootAndLeave'],
  },

  /** Вход запрещён изначально: снимается эффектом или квестом. */
  fixtureBlockedSite: {
    actionIds: ['fixture:lookAround', 'fixture:leaveSite'],
  },

  /** Каждый день с шансом 30% повышает заражение своей клетки. */
  fixtureDecaySite: {
    details: {
      faction: 'scavengers',
    },

    actionIds: ['fixture:lookAround', 'fixture:leaveSite'],

    regionLevelOverrides: {
      techLevel: 6,
    },

    regionLevelModifiers: {
      contamination: 2,
      threat: -1,
    },

    onDayPass: [
      {
        chance: 0.3,
        effects: [
          { type: 'changeRegionParameter', cellParam: 'contamination', delta: 1, max: 700 },
        ],
      },
    ],
  },
} satisfies PoiTemplateMap;
