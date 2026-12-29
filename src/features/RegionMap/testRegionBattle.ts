/** Общий мир для проверок боя на открытой карте, в фоне и после синхронизации. */
import { produce } from 'immer';

import { REGION_POI_CONTACT_DISTANCE } from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { synchronizeRegion } from '@/features/RegionMap/regionWorld';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { testObservation } from '@/systems/region/testGroup';
import { configureGameRng } from '@/systems/rolls/rng';
import { markFixturePoiForRemoval, startRegionGame } from '@/systems/world/testRegionEntry';
import type { NonCellPoiNode, RegionGroupRuntime } from '@/types/worldNode.types';

export type BattlePoi = NonCellPoiNode & { group: RegionGroupRuntime };

export const state = () => useGameState.getState();
export const update = (operation: (draft: StoreState) => void) =>
  useGameState.setState(produce(state(), operation));
export const controller = () =>
  new RegionController(createRegionSimulation(state()), synchronizeRegion);
export const read = () => {
  while (state().interactionSlice.currentInteraction?.currentEntry)
    state().interactionSlice.actions.continueInteraction();
};
export const victim = 'fixtureStealthGroup';
export const hunter = 'fixtureAggressiveGroup';
export function prepare() {
  update((draft) => {
    for (const [id, position] of Object.entries({
      fixtureCaravan: { x: 100, y: 1400 },
      fixturePatrol: { x: 100, y: 100 },
      fixtureCowardlyGroup: { x: 1400, y: 1400 },
      fixtureAggressiveGroup: { x: 600, y: 800 },
      fixtureStealthGroup: { x: 700, y: 800 },
    })) {
      const poi = draft.poiSlice.pois[id] as NonCellPoiNode;
      poi.regionPosition = position;
    }
    // Bootstrap initializes this region and the hunter's awareness.
    draft.party.regionPosition = { x: 1500, y: 400 };
    const poi = draft.poiSlice.pois[hunter] as NonCellPoiNode;
    // The reacting fixture has awareness from InitialWorldFactory.
    const memory = poi.group!.awareness;
    memory.maneuver = { type: 'pursue', task: 'moveToLastKnown', targetId: victim };
    memory.observations[victim] = {
      priorityScore: 0,
      until: draft.world.currentTime + 60 * 60000,
      lastSeenAt: draft.world.currentTime,
      lastKnownComposition: { headcount: 1, fighterPower: 1 },
      lastKnownPosition: { x: 700, y: 800 },
      ...scriptedDecision('aggressive'),
    };
    (draft.poiSlice.pois[victim] as NonCellPoiNode).details.discoveryState = 'hidden';
  });
}

export function isolatePair() {
  for (const id of ['fixtureCaravan', 'fixturePatrol', 'fixtureCowardlyGroup', 'fixtureDogDen'])
    markFixturePoiForRemoval(id);
}

/** Контакт при запуске. Четыре попадания слабой стороны убивают одного сильного бойца. */
export function prepareTimedBattle(start = state().world.currentTime) {
  isolatePair();
  update((draft) => {
    draft.world.currentTime = start;
    // Новая игра уже открыла регион с таверной.
    const region = draft.world.regions['0-0']!;
    region.lastSimulatedTime = start;
    draft.party.regionPosition = { x: 1136, y: 1104 };
    const attacker = draft.poiSlice.pois[hunter] as BattlePoi;
    const defender = draft.poiSlice.pois[victim] as BattlePoi;
    attacker.regionPosition = { x: 700 - REGION_POI_CONTACT_DISTANCE, y: 800 };
    attacker.population.headcount = 6;
    attacker.regionLevelOverrides.threat = 9;
    attacker.regionLevelOverrides.techLevel = 0;
    defender.population.headcount = 10;
    defender.regionLevelOverrides.threat = 0;
    defender.regionLevelOverrides.techLevel = 0;
    attacker.group.awareness.observations[victim] = testObservation(
      { x: 700, y: 800 },
      scriptedDecision('aggressive'),
      { time: start },
    );
  });
  configureGameRng({ mode: 'seeded', seed: 8292 });
}

/** Первый залп завершает бой с одной потерей, следующий бросок создаёт место. */
export const battlefieldSeed = 14;

export function prepareBattlefield(start = state().world.currentTime) {
  prepareTimedBattle(start);
  update((draft) => {
    for (const id of [hunter, victim]) {
      const poi = draft.poiSlice.pois[id] as BattlePoi;
      poi.regionLevelOverrides.threat = 4;
      poi.regionLevelOverrides.techLevel = 4;
      poi.regionLevelOverrides.prosperity = 4;
      if (id === victim) poi.population.headcount = 1;
    }
  });
  configureGameRng({ mode: 'seeded', seed: battlefieldSeed });
}

export const battlefieldId = 'dynamic:0-0:1';
export const battlefield = () => state().poiSlice.pois[battlefieldId] as NonCellPoiNode;

export function startBattleWorld() {
  startRegionGame();
  prepare();
}
