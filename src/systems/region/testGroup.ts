/**
 * Заготовки для тестов симуляции региона без запуска новой игры. По умолчанию
 * createTestGroup даёт один неподвижный отряд без разведки. В каждом
 * сценарии можно явно задать численность, силу, память и маршрут его участников.
 */
import { assert, expect } from 'vitest';

import { FACTION_DEFINITIONS } from '@/data/initial/factions';
import { PLAYER_REGION_SPEED } from '@/data/region.rules';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { observedTarget } from '@/systems/region/groupObservation';
import type {
  EncounterDecision,
  GroupAlert,
  RegionGroupSimulation,
} from '@/types/groupReaction.types';
import type {
  MobilePoiData,
  MobileRegionPoi,
  RegionBattle,
  RegionPoi,
  RegionPoiSnapshot,
  RegionPoint,
  RegionSimulation,
  RegionSize,
  VolunteerOrder,
} from '@/types/region.types';

/** Наблюдение одного бойца в проверках движения, где важны решение и координаты. */
export function testObservation(
  position: RegionPoint,
  decision: EncounterDecision,
  {
    previous,
    time = 0,
    priorityScore = 0,
    duration,
  }: {
    previous?: GroupAlert;
    time?: number;
    priorityScore?: number;
    duration?: number;
  } = {},
) {
  return observedTarget(
    previous,
    { position, headcount: 1, fighterPower: 1 },
    decision,
    time,
    priorityScore,
    duration,
  );
}

/** Проверяет, что после шага или загрузки карты отряд остался в регионе. */
export function expectMobilePoi(snapshot: RegionPoiSnapshot, id: string): MobileRegionPoi {
  const poi = snapshot.pois[id];
  assert(poi?.group, `Expected a mobile POI at ${id}`);
  return poi;
}

/** Снимок для проверки движения и боёв без загрузки мира. */
export function testRegionSnapshot(
  pois: Record<string, RegionPoi>,
  size: RegionSize,
  currentTime: number,
  activeBattles: RegionBattle[] = [],
): RegionPoiSnapshot {
  return {
    cellId: '0-0',
    nextDynamicPoiSequence: 1,
    pois,
    size,
    currentTime,
    activeBattles,
    defeatedPoiIds: [],
    departedPoiIds: [],
  };
}

/** Активная карта без загрузки мира. Для фоновых сценариев достаточно testRegionSnapshot. */
export function testRegionSimulation(overrides: Partial<RegionSimulation> = {}): RegionSimulation {
  return {
    ...testRegionSnapshot({}, { width: 1600, height: 1600 }, 0),
    travelMode: 'normal',
    partyBaseSpeed: PLAYER_REGION_SPEED,
    playerProfile: { faction: 'player', headcount: 1, fighterPower: 1, prosperity: 0 },
    partyPosition: { x: 100, y: 100 },
    partyActivity: null,
    members: [],
    scout: { perception: 50, scouting: 50 },
    ...overrides,
  };
}

/** Как в мире, фоновый расчёт получает время конца интервала. */
export function advanceClosed(sim: RegionPoiSnapshot, minutes: number, heldPoiId?: string) {
  sim.currentTime += minutes * 60_000;
  catchUpGroups(sim, minutes, heldPoiId);
}

/** С первого залпа на каждого живого бойца в очереди его стороны приходится одна запись. */
export function expectBattleQueues({ pois }: RegionPoiSnapshot, battle: RegionBattle) {
  for (const [index, side] of battle.sides.entries()) {
    const expected = side.flatMap(({ poiId }) => {
      // В составе остаются только живые мобильные POI.
      return Array<string>(pois[poiId].group!.headcount).fill(poiId);
    });
    const actual = battle.queues?.[index].map(({ poiId }) => poiId);
    expect(actual?.sort()).toEqual(expected.sort());
  }
}

/** Сценарии движения с рейдерами на стороне 0 и независимыми на стороне 1. */
export function testVolunteerOrder(side: 0 | 1): VolunteerOrder {
  return {
    type: 'volunteer',
    side,
    intents: {
      a: side === 0 ? 'sympathetic' : 'hostile',
      b: side === 1 ? 'sympathetic' : 'hostile',
    },
    pStart: 100,
  };
}

/** У каждого участника тестовой симуляции свои уровни, память и маршрут. */
export function createTestGroup(
  overrides: Partial<RegionGroupSimulation>,
): MobilePoiData<RegionGroupSimulation> {
  const faction = overrides.faction ?? 'raiders';
  return {
    regionLevelOverrides: { threat: 0, techLevel: 0, prosperity: 0, contamination: 0 },
    group: {
      faction,
      headcount: 1,
      fighterPower: 1,
      baseWalkSpeed: 24,
      stamina: 100,
      maxStamina: 100,
      priorityWeights: { advantage: 1 / 3, prosperity: 1 / 3, hostility: 1 / 3 },
      longTermGoal: { type: 'stationary' },
      // Все фракции тестовых отрядов задают правила реакции в начальных данных.
      groupReactionRules: FACTION_DEFINITIONS[faction].groupReactionRules!,
      reputation: 0,
      awareness: { observations: {}, maneuver: { type: 'ordinary' } },
      ...overrides,
    },
  };
}
