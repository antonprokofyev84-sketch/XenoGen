import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import {
  GAME_MINUTES_PER_REAL_SECOND,
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
  REGION_POI_CONTACT_DISTANCE,
} from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { synchronizeRegion } from '@/features/RegionMap/regionWorld';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { buildActionContext } from '@/systems/interaction/actionContext';
import { resolveInteractionOptions } from '@/systems/interaction/resolveOptions';
import { createParticipant } from '@/systems/region/groupBattle';
import {
  battleContact,
  orderBattleAssist,
  startGroupBattles,
} from '@/systems/region/groupContacts';
import { observedTarget } from '@/systems/region/groupManeuver';
import { groupSpeed } from '@/systems/region/groupMovement';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { createPoiNode } from '@/systems/world/initialWorldFactory';
import { resolveLocationPresentation } from '@/systems/world/locationPresentation';
import {
  enterFixtureHub,
  setFixturePopulationTemplate,
  setFixtureRegionTime,
} from '@/systems/world/testRegionEntry';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { CellNode, NonCellPoiNode, RegionGroupRuntime } from '@/types/worldNode.types';

type BattlePoi = NonCellPoiNode & { group: RegionGroupRuntime };

const state = () => useGameState.getState();
const update = (operation: (draft: StoreState) => void) =>
  useGameState.setState(produce(state(), operation));
const controller = () => new RegionController(createRegionSimulation(state()), synchronizeRegion);
const read = () => {
  while (state().interactionSlice.currentInteraction?.currentEntry)
    state().interactionSlice.actions.continueInteraction();
};
const victim = 'fixtureStealthGroup';
const hunter = 'fixtureAggressiveGroup';
function prepare() {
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
    draft.world.regions['0-0']!.partyPosition = { x: 1500, y: 400 };
    const poi = draft.poiSlice.pois[hunter] as NonCellPoiNode;
    // The reacting fixture has awareness from InitialWorldFactory.
    const memory = poi.group!.awareness;
    memory.maneuver = { type: 'pursue', task: 'moveToLastKnown', targetId: victim };
    memory.observations[victim] = {
      priorityScore: 0,
      until: draft.world.currentTime + 60 * 60000,
      lastSeenAt: draft.world.currentTime,
      lastKnownPosition: { x: 700, y: 800 },
      reaction: 'aggressive',
    };
    (draft.poiSlice.pois[victim] as NonCellPoiNode).details.discoveryState = 'hidden';
  });
}

function isolatePair() {
  for (const id of ['fixtureCaravan', 'fixturePatrol', 'fixtureCowardlyGroup', 'fixtureDogDen'])
    state().poiSlice.actions.markPoiForRemoval(id);
}

/** Контакт при запуске. Четыре попадания слабой стороны убивают одного сильного бойца. */
function prepareTimedBattle(start = state().world.currentTime) {
  isolatePair();
  update((draft) => {
    draft.world.currentTime = start;
    // Новая игра уже открыла регион с таверной.
    const region = draft.world.regions['0-0']!;
    region.lastSimulatedTime = start;
    region.partyPosition = { x: 1136, y: 1104 };
    const attacker = draft.poiSlice.pois[hunter] as BattlePoi;
    const defender = draft.poiSlice.pois[victim] as BattlePoi;
    attacker.regionPosition = { x: 700 - REGION_POI_CONTACT_DISTANCE, y: 800 };
    attacker.population.headcount = 6;
    attacker.regionLevelOverrides.threat = 9;
    attacker.regionLevelOverrides.techLevel = 0;
    defender.population.headcount = 10;
    defender.regionLevelOverrides.threat = 0;
    defender.regionLevelOverrides.techLevel = 0;
    attacker.group.awareness.observations[victim] = observedTarget(
      undefined,
      { x: 700, y: 800 },
      'aggressive',
      start,
      0,
    );
  });
  configureGameRng({ mode: 'seeded', seed: 41 });
}

/** Первый залп завершает бой с одной потерей, следующий бросок создаёт место. */
const battlefieldSeed = 140;

function prepareBattlefield(start = state().world.currentTime) {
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

const battlefieldId = 'dynamic:0-0:1';
const battlefield = () => state().poiSlice.pois[battlefieldId] as NonCellPoiNode;

function advanceToFirstVolley(path: string, seed: number) {
  if (path === 'active') {
    configureGameRng({ mode: 'seeded', seed });
    const instance = controller();
    instance.togglePause();
    instance.advance(5 / GAME_MINUTES_PER_REAL_SECOND);
    return instance.getSimulation();
  }
  enterFixtureHub();
  read();
  configureGameRng({ mode: 'seeded', seed });
  state().world.actions.changeTime(5);
  expect(state().poiSlice.pois[victim]).toBeUndefined();
  expect(state().world.regions['0-0']?.lastSimulatedTime).toBe(state().world.currentTime);
  state().world.actions.travelToPoi('0-0');
  return createRegionSimulation(state());
}

function battleState(instance: RegionController) {
  const { currentTime, activeBattles, groupBattles, pois } = instance.getSimulation();
  return structuredClone({
    currentTime,
    activeBattles,
    groupBattles,
    counts: [pois[hunter]?.group?.headcount, pois[victim]?.group?.headcount],
  });
}

beforeEach(() => {
  configureGameRng({ mode: 'seeded', seed: 812 });
  useGameState.setState(useGameState.getInitialState(), true);
  state().characters.actions.resetProtagonist();
  state().world.actions.startNewGame();
  prepare();
});
afterEach(() => configureGameRng({ mode: 'random' }));

describe('NPC battle world transactions', () => {
  it('resumes an assist after a sync and cancels it on pending and physical removal', () => {
    // В этой сцене первый динамический ID может получить только место боя.
    state().poiSlice.actions.markPoiForRemoval('fixtureDogDen');
    setFixtureRegionTime(new Date('2069-05-10T23:56:00').getTime());
    const sim = createRegionSimulation(state());
    const escort = 'fixturePatrol';
    startGroupBattles(
      sim.pois,
      sim.activeBattles,
      [battleContact(hunter, victim)],
      sim.currentTime,
    );
    const battle = sim.activeBattles[0];
    orderBattleAssist(sim, escort, battle, 1);
    const patrol = sim.pois[escort];
    patrol.position = {
      x: battle.position.x + REGION_POI_CONTACT_DISTANCE + groupSpeed(patrol) * 3,
      y: battle.position.y,
    };
    const instance = new RegionController(sim, synchronizeRegion);
    instance.togglePause();
    instance.advance(1 / GAME_MINUTES_PER_REAL_SECOND);
    instance.navigate('characterDetails');
    state().ui.closeCharacterDetails();
    const reopened = controller();
    const resumed = reopened.getSimulation().pois[escort];
    expect(resumed.group?.awareness.maneuver).toMatchObject({
      type: 'assist',
      battleId: battle.id,
      side: 1,
      waypoint: battle.position,
    });
    expect(resumed.group?.awareness.maneuver).not.toBe(patrol.group?.awareness.maneuver);
    expect(resumed.position).toEqual(patrol.position);
    reopened.togglePause();
    reopened.advance(2 / GAME_MINUTES_PER_REAL_SECOND);
    const joined = reopened.getSimulation();
    expect(joined.activeBattles[0]).toMatchObject({
      nextTickAt: battle.nextTickAt,
      sides: [[{ poiId: hunter }], [{ poiId: victim }, { poiId: escort }]],
    });
    expect(joined.pois[escort].position).toEqual(battle.position);
    // fixturePatrol — мобильная группа, в исходном снимке пройдена первая минута.
    expect(joined.pois[escort].group?.stamina).toBeCloseTo(patrol.group!.stamina - 2);

    // В мире осталась фиксация первой минуты, когда охрана ещё в пути.
    state().poiSlice.actions.markPoiForRemoval(victim);
    const pending = createRegionSimulation(state());
    expect(pending.activeBattles).toEqual([]);
    expect(pending.pois[escort].group?.awareness.maneuver).toEqual({ type: 'ordinary' });
    state().world.actions.changeTime(3);
    expect(state().world.regions['0-0']?.activeBattles).toEqual([]);
    const saved = state().poiSlice.pois[escort] as NonCellPoiNode;
    expect(saved.group?.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(battlefield()).toBeUndefined();
  });

  it('preserves losses of a departing patrol in the snapshot and the saved battle', () => {
    setFixtureRegionTime(new Date('2069-05-10T23:59:00').getTime());
    const sim = createRegionSimulation(state());
    startGroupBattles(
      sim.pois,
      sim.activeBattles,
      [battleContact(hunter, victim)],
      sim.currentTime,
    );
    const patrol = sim.pois.fixturePatrol;
    const participant = createParticipant('fixturePatrol', patrol);
    sim.activeBattles[0].sides[1].push(participant);
    // У патруля из двух бойцов одна потеря к моменту выхода из боя.
    participant.damageTaken = 1;
    patrol.group!.headcount = 1;
    state().world.actions.synchronizeRegion(sim);
    state().poiSlice.actions.markPoiForRemoval('fixturePatrol');

    const losses = [{ poiId: 'fixturePatrol', lost: 1, regionLevels: patrol.regionLevelOverrides }];
    expect(createRegionSimulation(state()).activeBattles[0].departed).toEqual(losses);
    state().world.actions.changeTime(1);
    expect(state().world.regions['0-0']?.activeBattles[0].departed).toEqual(losses);
  });
  it('removes the caravan once, then finishes the escort battle during a visit to town', () => {
    const caravan = 'fixtureCaravan';
    const escort = 'fixturePatrol';
    for (const id of [victim, 'fixtureCowardlyGroup'])
      state().poiSlice.actions.markPoiForRemoval(id);
    update((draft) => {
      for (const [id, headcount] of Object.entries({ [hunter]: 5, [caravan]: 1, [escort]: 2 })) {
        const poi = draft.poiSlice.pois[id] as BattlePoi;
        poi.regionPosition = { x: 700, y: 800 };
        poi.population.headcount = headcount;
        poi.regionLevelOverrides = {
          techLevel: 0,
          threat: 0,
          prosperity: id === caravan ? 9 : 0,
          contamination: 0,
        };
      }
    });
    const sim = createRegionSimulation(state());
    const start = sim.currentTime;
    configureGameRng({ mode: 'seeded', seed: 8 });
    startGroupBattles(sim.pois, sim.activeBattles, [battleContact(hunter, caravan)], start);
    const battle = sim.activeBattles[0];
    orderBattleAssist(sim, escort, battle, 1);
    const instance = new RegionController(sim, synchronizeRegion);
    instance.togglePause();
    instance.advance(5 / GAME_MINUTES_PER_REAL_SECOND);
    expect(sim.groupBattles).toMatchObject([
      { winnerIds: [], loserIds: [caravan], time: start + 5 * 60000 },
    ]);
    expect(sim.pois[caravan]).toBeUndefined();
    expect(sim.pois[escort].group?.headcount).toBe(1);
    expect(state().poiSlice.pois[caravan]).toBeDefined();
    state().world.actions.synchronizeRegion(sim);
    expect(state().poiSlice.pois[caravan]).toBeUndefined();
    expect(state().poiSlice.pois['0-0'].childPoiIds).not.toContain(caravan);
    const reopened = createRegionSimulation(state());
    expect(reopened.groupBattles).toEqual([]);
    expect(reopened.activeBattles).toMatchObject([
      {
        sides: [[{ poiId: hunter }], [{ poiId: escort, damageTaken: 1 }]],
        departed: [{ poiId: caravan, lost: 1, regionLevels: { prosperity: 9 } }],
        nextTickAt: start + 10 * 60000,
      },
    ]);
    expect(battlefield()).toBeUndefined();

    enterFixtureHub();
    read();
    state().world.actions.changeTime(5);
    state().world.actions.travelToPoi('0-0');
    expect(state().world.regions['0-0']?.activeBattles).toEqual([]);
    expect(state().poiSlice.pois[escort]).toBeUndefined();
    expect(state().poiSlice.pois[hunter]).toBeDefined();
    // Богатство каравана 9 с весом 1 и охраны 0 с весом 2.
    expect(battlefield().regionLevelOverrides?.prosperity).toBe(3);
    expect(state().world.regions['0-0']?.nextDynamicPoiSequence).toBe(2);
    expect(createRegionSimulation(state()).groupBattles).toEqual([]);
  });

  it('opens the battlefield before a slot change, commits the outcome once and leaves normally', () => {
    prepareBattlefield();
    // У региона три двойки, у обеих сторон три четвёрки.
    state().poiSlice.actions.modifyCellRegionParameter('0-0', 'threat', 100);
    state().poiSlice.actions.modifyCellRegionParameter('0-0', 'prosperity', -100);
    update((draft) => {
      (draft.poiSlice.pois[victim] as NonCellPoiNode).details.discoveryState = 'revealed';
      // Партия видит обе группы и стоит чуть дальше дистанции контакта.
      draft.world.regions['0-0']!.partyPosition = { x: 650, y: 800 };
    });
    const instance = controller();
    instance.togglePause();
    instance.advance(1 / GAME_MINUTES_PER_REAL_SECOND);
    expect(instance.hud.getState().battles).toHaveLength(1);
    instance.advance(4 / GAME_MINUTES_PER_REAL_SECOND);
    expect(instance.hud.getState()).toMatchObject({ battles: [], battleSmoke: [] });
    expect(instance.hud.getState().medallions).toContainEqual({
      id: battlefieldId,
      templateId: 'battlefield',
      discoveryState: 'revealed',
    });
    expect(instance.getSimulation().pois[battlefieldId]).toMatchObject({
      position: { x: 687, y: 800 },
      discoveryDifficulty: 20,
      lifetimeDaysLeft: 2,
    });
    expect(battlefield()).toBeUndefined();
    expect(state().poiSlice.pois[victim]).toBeDefined();
    instance.moveToPoi(battlefieldId);
    instance.advance(1);
    expect(instance.hud.getState().arrivedPoiId).toBe(battlefieldId);
    const changed = vi.fn();
    const unsubscribe = useGameState.subscribe(changed);
    instance.confirmEntry();
    unsubscribe();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(state().poiSlice.pois[victim]).toBeUndefined();
    expect(state().party.currentPartyPosition).toBe(battlefieldId);
    expect(state().interactionSlice.currentInteraction).toMatchObject({
      poiId: battlefieldId,
      activeFrameId: 'battlefield',
    });
    const regionLevels = { techLevel: 4, prosperity: 4, threat: 4, contamination: 0 };
    expect(buildActionContext(state()).regionLevels).toEqual(regionLevels);
    expect(resolveLocationPresentation(state(), battlefieldId)).toMatchObject({
      title: 'Recent Battlefield',
      regionLevels,
    });
    expect(battlefield().regionLevelOverrides).toEqual({ techLevel: 4, prosperity: 4, threat: 4 });
    expect(resolveLocationPresentation(state(), '0-0').regionLevels).toEqual({
      techLevel: 2,
      prosperity: 2,
      threat: 2,
      contamination: 0,
    });
    state().poiSlice.actions.modifyCellRegionParameter('0-0', 'contamination', 100);
    expect(buildActionContext(state()).regionLevels).toEqual({ ...regionLevels, contamination: 1 });
    read();
    const options = resolveInteractionOptions(state());
    expect(Object.values(options.actions).flat()).not.toContainEqual(
      expect.objectContaining({ actionId: 'system:leavePoi' }),
    );
    expect(options.navigation.poiTransitions).toMatchObject([
      { direction: 'parent', poiId: '0-0', isDisabled: false },
    ]);
    state().world.actions.travelToPoi('0-0');
    expect(state().ui.currentScreen).toBe('regionMap');
    const reopened = controller();
    expect(reopened.getSimulation().groupBattles).toEqual([]);
    expect(reopened.getSimulation().pois[battlefieldId].lifetimeDaysLeft).toBe(2);
    reopened.navigate('strategicMap');
    state().ui.closeStrategicMap();
    expect(state().world.regions['0-0']?.nextDynamicPoiSequence).toBe(2);
    expect(state().poiSlice.pois['0-0'].childPoiIds.filter((id) => id === battlefieldId)).toEqual([
      battlefieldId,
    ]);
    expect(battlefield().details.visitedTimes).toBe(1);
  });

  it.each([
    { path: 'active', nightlyRecovery: 1, expected: 3 },
    { path: 'background', nightlyRecovery: 1, expected: 3 },
    { path: 'active', nightlyRecovery: 0, expected: 2 },
    { path: 'background', nightlyRecovery: 0, expected: 2 },
  ])(
    'applies recovery $nightlyRecovery to the survivor after the midnight volley ($path)',
    ({ path, nightlyRecovery, expected }) => {
      const start = new Date('2069-05-10T23:55:00').getTime();
      prepareBattlefield(start);
      setFixturePopulationTemplate(hunter, { headcount: 3, nightlyRecovery });
      update((draft) => {
        // При seed 264 обе стороны теряют по одному бойцу.
        const poi = draft.poiSlice.pois[hunter] as BattlePoi;
        poi.population.headcount = 3;
        poi.regionLevelOverrides.prosperity = 8;
      });
      const simulation = advanceToFirstVolley(path, 264);
      expect(simulation.pois[hunter].group?.headcount).toBe(expected);
      expect(state().poiSlice.pois[victim]).toBeUndefined();
      // Уровень места учитывает обе потери даже при успешном пополнении победителя.
      expect(battlefield().regionLevelOverrides?.prosperity).toBe(6);
      expect(createRegionSimulation(state()).pois[hunter].group).toMatchObject({
        headcount: expected,
        maxHeadcount: 3,
      });
    },
  );

  it.each(['active', 'background'])(
    'skips both recovery sources for both sides of an ongoing fight (%s)',
    (path) => {
      const start = new Date('2069-05-10T23:59:00').getTime();
      prepareTimedBattle(start);
      setFixturePopulationTemplate('fixtureHub', { headcount: 10 });
      for (const id of [hunter, victim])
        setFixturePopulationTemplate(id, { headcount: 3, nightlyRecovery: 1 });
      update((draft) => {
        const hub = draft.poiSlice.pois.fixtureHub as NonCellPoiNode;
        hub.population = { headcount: 10, maxHeadcount: 10 };
        for (const id of [hunter, victim]) {
          const poi = draft.poiSlice.pois[id] as BattlePoi;
          poi.population = { headcount: 2, maxHeadcount: 3 };
          poi.group.basePoiId = hub.id;
        }
      });
      if (path === 'active') {
        const instance = controller();
        instance.togglePause();
        instance.advance(1 / GAME_MINUTES_PER_REAL_SECOND);
      } else {
        enterFixtureHub();
        read();
        state().world.actions.changeTime(1);
      }
      expect(state().world.currentTime).toBe(start + 60_000);
      expect(state().world.regions['0-0']?.activeBattles).toHaveLength(1);
      const pois = state().poiSlice.pois;
      expect((pois.fixtureHub as NonCellPoiNode).population?.headcount).toBe(10);
      for (const id of [hunter, victim])
        expect((pois[id] as BattlePoi).population.headcount).toBe(2);
    },
  );

  it.for(['active', 'background'])(
    'counts midnight once for a battle ending at midnight (%s)',
    (path, { onTestFinished }) => {
      const start = new Date('2069-05-10T23:55:00').getTime();
      prepareBattlefield(start);
      // Погибший на границе отряд уже не участвует в дневных правилах.
      const template = POI_TEMPLATES.fixtureStealthGroup;
      onTestFinished(() => {
        POI_TEMPLATES.fixtureStealthGroup = template;
      });
      POI_TEMPLATES.fixtureStealthGroup = {
        ...template,
        onDayPass: [
          { effects: [{ type: 'changeRegionParameter', cellParam: 'threat', delta: 10 }] },
        ],
      };
      advanceToFirstVolley(path, battlefieldSeed);
      expect(state().poiSlice.pois['0-0']).toMatchObject({
        details: { regionParameters: { threat: 150 } },
      });
      expect(state().world.currentTime).toBe(start + 5 * 60000);
      expect(state().poiSlice.pois[victim]).toBeUndefined();
      expect(battlefield()).toMatchObject({
        templateId: 'battlefield',
        regionPosition: { x: 687, y: 800 },
        regionLevelOverrides: { techLevel: 4, prosperity: 4, threat: 4 },
        details: { lifetimeDaysLeft: 1, discoveryState: 'hidden' },
      });
      expect(
        controller()
          .hud.getState()
          .medallions.some(({ id }) => id === battlefieldId),
      ).toBe(false);
      state().world.actions.changeTime(24 * 60);
      expect(battlefield()).toBeUndefined();
      expect(state().poiSlice.pois['0-0'].childPoiIds).not.toContain(battlefieldId);
    },
  );

  it('skips an already expired battlefield on return after two days without reusing its ID', () => {
    prepareBattlefield();
    enterFixtureHub();
    read();
    configureGameRng({ mode: 'seeded', seed: battlefieldSeed });
    state().world.actions.changeTime(48 * 60);
    expect(state().world.regions['0-0']?.nextDynamicPoiSequence).toBe(2);
    expect(battlefield()).toBeUndefined();
    state().world.actions.travelToPoi('0-0');
    expect(state().poiSlice.pois[victim]).toBeUndefined();
    expect(state().world.regions['0-0']?.nextDynamicPoiSequence).toBe(2);
    expect(battlefield()).toBeUndefined();
    expect(state().poiSlice.pois['0-0'].childPoiIds).not.toContain(battlefieldId);
    expect(controller().getSimulation().pois[battlefieldId]).toBeUndefined();
  });

  it('shows smoke before scouting and keeps a single known side when reaching the fight and reopening the map', () => {
    prepareTimedBattle(state().world.currentTime + 4 * 60_000);
    update((draft) => {
      // prepareTimedBattle ставит группы на дистанцию контакта с центром (687, 800).
      const region = draft.world.regions['0-0']!;
      region.partyPosition = { x: 657, y: 800 };
    });
    const instance = controller();
    const hud = instance.hud.getState;
    instance.togglePause();
    instance.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
    expect(hud().battles).toEqual([]);
    const smoke = hud().battleSmoke;
    expect(smoke).toMatchObject([{ x: 687, y: 800 }]);
    instance.moveToPoi(hunter);
    instance.moveToPoi(victim);
    expect(hud().target).toBeNull();
    instance.moveToPoint({ x: 687, y: 800 });
    instance.advance(0.9 / GAME_MINUTES_PER_REAL_SECOND);
    expect(hud().battleSmoke).toBe(smoke);
    expect(hud().battles).toMatchObject([
      {
        discoveryState: 'revealed',
        x: 687,
        y: 800,
        details: 'Aggressive test group · 6 fighters · Power 24\nUnidentified party',
      },
    ]);
    expect(instance.getSimulation().pois[victim].discoveryState).toBe('hidden');
    instance.advance(10);
    expect(hud()).toMatchObject({ paused: true, arrivedPoiId: null, target: null });
    expect(instance.getSimulation().partyPosition).toEqual({ x: 687, y: 800 });
    instance.navigate('strategicMap');
    state().ui.closeStrategicMap();
    const reopened = controller();
    expect(reopened.hud.getState().battles).toEqual(hud().battles);
    expect(reopened.hud.getState().battleSmoke).toEqual(smoke);
    expect(reopened.getSimulation().pois[victim].discoveryState).toBe('hidden');
    reopened.moveToPoi(hunter);
    reopened.moveToPoi(victim);
    expect(reopened.hud.getState()).toMatchObject({ arrivedPoiId: null, target: null });
  });

  it('refreshes both known strengths from live losses and removes smoke with the last volley', () => {
    prepareTimedBattle();
    update((draft) => {
      (draft.poiSlice.pois[victim] as NonCellPoiNode).details.discoveryState = 'revealed';
    });
    const instance = controller();
    const hud = instance.hud.getState;
    instance.togglePause();
    instance.advance(1 / GAME_MINUTES_PER_REAL_SECOND);
    const [battle] = hud().battles;
    expect(battle.details).toBe(
      'Aggressive test group · 6 fighters · Power 24\nConcealed scouts · 10 fighters · Power 10',
    );
    instance.advance(9 / GAME_MINUTES_PER_REAL_SECOND);
    expect(hud().battles[0].details).toBe(
      'Aggressive test group · 5 fighters · Power 20\nConcealed scouts · 6 fighters · Power 6',
    );
    expect(hud().battleSmoke).toHaveLength(1);
    instance.navigate('characterDetails');
    state().ui.closeCharacterDetails();
    const reopened = controller();
    expect(reopened.hud.getState().battles).toEqual(hud().battles);
    reopened.togglePause();
    reopened.advance(10 / GAME_MINUTES_PER_REAL_SECOND);
    expect(reopened.hud.getState()).toMatchObject({ battles: [], battleSmoke: [] });
    expect(reopened.hud.getState().medallions.some(({ id }) => id === hunter)).toBe(true);
  });

  it('preserves every volley and the next roll across pause, inventory and regional overview', () => {
    prepareTimedBattle();
    const start = state().world.currentTime;
    const continuous = controller();
    continuous.togglePause();
    const intervals = [2, 3, 4.9, 0.1, 5, 5];
    const expected = intervals.map((minutes) => {
      continuous.advance(minutes / GAME_MINUTES_PER_REAL_SECOND);
      return battleState(continuous);
    });
    const next = gameRng();
    expect(expected[1].activeBattles[0].sides[0][0].damageTaken).toBe(0.25);
    expect(expected[3].counts).toEqual([5, 6]);
    expect(expected.at(-1)?.groupBattles).toMatchObject([
      { winnerIds: [hunter], loserIds: [victim], time: start + 20 * 60000 },
    ]);

    configureGameRng({ mode: 'seeded', seed: 41 });
    let instance = controller();
    for (const [i, minutes] of intervals.entries()) {
      expect(instance.hud.getState().paused).toBe(true);
      instance.togglePause();
      instance.advance(minutes / GAME_MINUTES_PER_REAL_SECOND);
      instance.pause();
      instance.advance(60);
      expect(battleState(instance)).toEqual(expected[i]);
      const screen = i % 2 === 0 ? 'characterDetails' : 'strategicMap';
      instance.navigate(screen);
      expect(state().ui.currentScreen).toBe(screen);
      expect(state().world.currentTime).toBe(expected[i].currentTime);
      expect(state().world.regions['0-0']).toMatchObject({
        lastSimulatedTime: expected[i].currentTime,
        activeBattles: expected[i].activeBattles,
      });
      if (screen === 'characterDetails') state().ui.closeCharacterDetails();
      else state().ui.closeStrategicMap();
      instance = controller();
      expect(battleState(instance)).toEqual({ ...expected[i], groupBattles: [] });
    }
    expect(state().poiSlice.pois[victim]).toBeUndefined();
    expect(gameRng()).toBe(next);
  });

  it.each(['11:50', '23:50'])(
    'commits the coincident volley once at the slot after %s',
    (clock) => {
      const start = new Date(`2069-05-10T${clock}:00`).getTime();
      prepareTimedBattle(start);
      const instance = controller();
      instance.togglePause();
      const changed = vi.fn();
      const unsubscribe = useGameState.subscribe(changed);
      instance.advance(10 / GAME_MINUTES_PER_REAL_SECOND);
      unsubscribe();
      expect(changed).toHaveBeenCalledTimes(1);
      expect(state().world.currentTime).toBe(start + 10 * 60000);
      const checkpoint = battleState(instance);
      expect(checkpoint.counts).toEqual([5, 6]);
      expect(checkpoint.activeBattles).toMatchObject([
        {
          nextTickAt: start + 15 * 60000,
          sides: [[{ damageTaken: 1 }], [{ damageTaken: 4 }]],
        },
      ]);
      expect(battleState(controller())).toEqual(checkpoint);
      const site = state().poiSlice.pois.fixtureTempSite as NonCellPoiNode;
      expect(site.details.lifetimeDaysLeft).toBe(clock === '23:50' ? 1 : 2);
      instance.advance(5 / GAME_MINUTES_PER_REAL_SECOND);
      expect(instance.getSimulation().activeBattles[0].nextTickAt).toBe(start + 20 * 60000);
      expect(battleState(controller())).toEqual(checkpoint);
    },
  );

  it.each([
    { entryMinute: 2, seed: 41 },
    { entryMinute: 5, seed: 45 },
  ])(
    'applies each due volley once after entering the inn at minute $entryMinute',
    ({ entryMinute, seed }) => {
      prepareTimedBattle();
      state().inventory.actions.modifyMoney('protagonist', 100);
      state().characters.actions.resetStaminaToMax('protagonist');
      const start = state().world.currentTime;
      const instance = controller();
      instance.togglePause();
      instance.advance(entryMinute / GAME_MINUTES_PER_REAL_SECOND);
      const before = battleState(instance);
      const continuous = new RegionController(
        structuredClone(instance.getSimulation()),
        synchronizeRegion,
      );
      instance.moveToPoi('fixtureHub');
      instance.confirmEntry();
      read();
      state().interactionSlice.actions.startNpcConversation('keeper', 'fixtureKeeper');
      read();
      expect(state().interactionSlice.currentInteraction?.npcId).toBe('fixtureKeeper');
      state().interactionSlice.actions.performAction('fixture:buyDrink');
      read();
      state().interactionSlice.actions.performAction('fixture:leaveSlot');
      read();
      const end = start + (entryMinute + 15) * 60000;
      expect(state().world.currentTime).toBe(end);
      expect(state().world.regions['0-0']).toMatchObject({
        activeBattles: before.activeBattles,
        lastSimulatedTime: before.currentTime,
      });

      // Разговор имеет собственные броски. Сравниваем только один и тот же интервал боя.
      configureGameRng({ mode: 'seeded', seed });
      continuous.togglePause();
      continuous.advance(15 / GAME_MINUTES_PER_REAL_SECOND);
      const expected = battleState(continuous);
      const next = gameRng();
      configureGameRng({ mode: 'seeded', seed });
      state().world.actions.travelToPoi('0-0');
      expect(state().ui.currentScreen).toBe('regionMap');
      expect(state().world.regions['0-0']?.lastSimulatedTime).toBe(end);
      expect(battleState(controller())).toEqual({ ...expected, groupBattles: [] });
      if (entryMinute === 2) {
        expect(expected.activeBattles[0].nextTickAt).toBe(start + 20 * 60000);
        expect(expected.counts).toEqual([5, 6]);
      } else {
        expect(expected.groupBattles).toMatchObject([
          { winnerIds: [hunter], loserIds: [victim], time: end },
        ]);
        expect(expected.counts).toEqual([5, undefined]);
        expect(state().poiSlice.pois[victim]).toBeUndefined();
      }
      expect(gameRng()).toBe(next);
    },
  );

  it('commits contact positions, clock, tree and observer cleanup atomically without revealing hidden fighters', () => {
    update((draft) => {
      const child = createPoiNode(
        { id: 'battleChild', templateId: 'fixtureOpenSite', parentId: victim, details: {} },
        draft.poiSlice.pois['0-0'] as CellNode,
        POI_TEMPLATES.fixtureOpenSite,
      );
      draft.poiSlice.pois[child.id] = child;
      draft.poiSlice.pois[victim].childPoiIds.push(child.id);
      draft.inventory.containers[victim] = { items: [], money: 7 };
      draft.inventory.containers[child.id] = { items: [], money: 3 };
      const observer = draft.poiSlice.pois.fixtureCowardlyGroup as NonCellPoiNode;
      // The cowardly fixture has initialized awareness.
      observer.group!.awareness.observations[victim] = {
        priorityScore: 0,
        until: draft.world.currentTime + 60 * 60000,
        lastSeenAt: draft.world.currentTime,
        lastKnownPosition: { x: 700, y: 800 },
        reaction: 'cowardly',
      };
    });
    const instance = controller();
    const start = state().world.currentTime;
    const seen: StoreState[] = [];
    const unsubscribe = useGameState.subscribe((value) => seen.push(value));
    instance.togglePause();
    instance.advance(6 / GAME_MINUTES_PER_REAL_SECOND);
    expect(seen).toHaveLength(0);
    const [active] = instance.getSimulation().activeBattles;
    expect(instance.hud.getState().battles).toEqual([]);
    const travel = 100 - REGION_POI_CONTACT_DISTANCE;
    expect(active.nextTickAt).toBe(
      start +
        Math.round((travel / (31 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * 1.5)) * 60000) +
        300000,
    );
    expect(active.position).toEqual({ x: 700 - REGION_POI_CONTACT_DISTANCE / 2, y: 800 });
    expect(instance.getSimulation().pois[victim].discoveryState).toBe('hidden');
    instance.advance(30 / GAME_MINUTES_PER_REAL_SECOND);
    const [battle] = instance.getSimulation().groupBattles;
    expect(battle).toMatchObject({
      winnerIds: [hunter],
      loserIds: [victim],
      position: active.position,
    });
    const winner = instance.getSimulation().pois[hunter];
    expect(winner.group?.awareness.maneuver.type).toBe('ordinary');
    expect(winner.position).not.toEqual(battle.position);
    expect(instance.getSimulation().pois[victim]).toBeUndefined();
    expect(instance.hud.getState().paused).toBe(false);
    instance.navigate('strategicMap');
    unsubscribe();
    expect(seen).toHaveLength(1);
    const [committed] = seen;
    expect(committed.poiSlice.pois[victim]).toBeUndefined();
    expect(committed.world.currentTime).toBe(start + 36 * 60000);
    expect(committed.poiSlice.pois[hunter]).toHaveProperty('regionPosition', winner.position);
    expect(committed.poiSlice.pois.battleChild).toBeUndefined();
    expect(committed.inventory.containers[victim]).toBeUndefined();
    expect(committed.inventory.containers.battleChild).toBeUndefined();
    expect(committed.poiSlice.pois['0-0'].childPoiIds).not.toContain(victim);
    const observer = committed.poiSlice.pois.fixtureCowardlyGroup as NonCellPoiNode;
    expect(observer.group?.awareness.observations[victim]).toBeUndefined();
    expect(observer.group?.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(state().interactionSlice.currentInteraction).toBeNull();
    expect(state().ui.currentScreen).toBe('strategicMap');
    state().ui.closeStrategicMap();
    const reopened = controller().getSimulation();
    expect(reopened.groupBattles).toHaveLength(0);
    expect(reopened.pois[victim]).toBeUndefined();
  });
  it('commits every defeated group from a shared outcome in one transaction', () => {
    const sim = createRegionSimulation(state());
    const winnerIds = [hunter, 'fixtureCaravan'];
    const loserIds = [victim, 'fixturePatrol'];
    for (const id of loserIds) delete sim.pois[id];
    sim.groupBattles.push({
      winnerIds,
      loserIds,
      time: sim.currentTime,
      position: { x: 600, y: 800 },
    });
    const observed: StoreState[] = [];
    const unsubscribe = useGameState.subscribe((value) => observed.push(value));
    state().world.actions.synchronizeRegion(sim);
    unsubscribe();

    expect(observed).toHaveLength(1);
    for (const id of loserIds) expect(state().poiSlice.pois[id]).toBeUndefined();
    for (const id of winnerIds) expect(state().poiSlice.pois[id]).toBeDefined();
    expect(createRegionSimulation(state()).groupBattles).toEqual([]);
  });
  it('pauses and clears a player route when its target joins a battle', () => {
    update((draft) => {
      (draft.poiSlice.pois[victim] as NonCellPoiNode).details.discoveryState = 'revealed';
    });
    const instance = controller();
    instance.moveToPoi(victim);
    instance.advance(10);
    expect(instance.hud.getState()).toMatchObject({
      paused: true,
      targetLost: true,
      target: null,
      arrivedPoiId: null,
    });
    expect(state().poiSlice.pois[victim]).toBeDefined();
    expect(instance.hud.getState().medallions.some((poi) => poi.id === victim)).toBe(false);
    instance.navigate('characterDetails');
    expect(state().world.regions['0-0']?.movementTarget).toBeNull();
    expect(state().poiSlice.pois[victim]).toBeDefined();
    const active = instance.getSimulation().activeBattles;
    expect(active).toHaveLength(1);
    state().ui.closeCharacterDetails();
    const reopened = controller().getSimulation();
    expect(reopened.activeBattles).toEqual(active);
    expect(reopened.activeBattles[0].initiatorId).toBe(hunter);
    expect(reopened.activeBattles[0].sides).not.toBe(active[0].sides);
    expect(reopened.activeBattles[0].sides[0][0]).not.toBe(active[0].sides[0][0]);
    expect(reopened.groupBattles).toEqual([]);
  });
  it('shows the existing marker instead of both revealed parties until the battle ends', () => {
    update((draft) => {
      (draft.poiSlice.pois[victim] as NonCellPoiNode).details.discoveryState = 'revealed';
    });
    const instance = controller();
    instance.togglePause();
    instance.advance(2);
    const [battle] = instance.hud.getState().battles;
    expect(battle.details).toContain('Aggressive test group');
    expect(battle.details).toContain('Concealed scouts');
    expect(
      instance.hud.getState().medallions.some(({ id }) => id === hunter || id === victim),
    ).toBe(false);
    instance.advance(1.5);
    expect(instance.hud.getState().battles).toHaveLength(1);
    instance.advance(10);
    expect(instance.hud.getState().battles).toEqual([]);
    expect(instance.getSimulation().groupBattles).toHaveLength(1);
    expect(state().poiSlice.pois[victim]).toBeDefined();
  });
  it.each([60, 3 * 24 * 60])(
    'resolves %i minutes of a POI visit once without repeating clocks or day effects',
    (minutes) => {
      // Проверяем одну пару. За сутки победитель иначе успевает проиграть следующий бой.
      isolatePair();
      enterFixtureHub();
      read();
      const start = state().world.currentTime;
      state().world.actions.changeTime(minutes);
      const time = state().world.currentTime;
      const worldBefore = state().poiSlice.pois['1-0'];
      const changed = vi.fn();
      const unsubscribe = useGameState.subscribe(changed);
      state().world.actions.travelToPoi('0-0');
      unsubscribe();
      expect(changed).toHaveBeenCalledTimes(1);
      expect(state().world.currentTime).toBe(time);
      expect(time).toBe(start + minutes * 60000);
      expect(state().poiSlice.pois['1-0']).toEqual(worldBefore);
      expect(state().poiSlice.pois[victim]).toBeUndefined();
      const poi = state().poiSlice.pois[hunter] as NonCellPoiNode;
      expect(poi).toBeDefined();
      expect(poi.group?.awareness.observations[PLAYER_REGION_ACTOR_ID]).toBeUndefined();
      const position = poi.regionPosition;
      const first = controller();
      first.navigate('characterDetails');
      configureGameRng({ mode: 'seeded', seed: 44 });
      state().ui.closeCharacterDetails();
      expect((state().poiSlice.pois[hunter] as NonCellPoiNode).regionPosition).toEqual(position);
      expect(state().poiSlice.pois[victim]).toBeUndefined();
      expect(gameRng()).toBe(createSeededRng(44)());
      expect(state().world.regions['0-0']?.lastSimulatedTime).toBe(time);
    },
  );
  it('protects the visited speaker across midnight throughout a conversation', () => {
    setFixtureRegionTime(new Date('2069-05-10T23:30:00').getTime());
    // Время последнего наблюдения охотника отсчитывается от момента перед встречей.
    prepare();
    update((draft) => {
      // Same bootstrapped region; establish contact before opening the interaction.
      draft.world.regions['0-0']!.partyPosition = { x: 700, y: 800 };
      (draft.poiSlice.pois[victim] as NonCellPoiNode).details.discoveryState = 'revealed';
    });
    const instance = controller();
    instance.moveToPoi(victim);
    instance.confirmEntry();
    read();
    state().interactionSlice.actions.performAction('fixture:groupSpeak');
    read();
    const contact = (state().poiSlice.pois[victim] as NonCellPoiNode).regionPosition;
    const start = state().world.currentTime;
    state().interactionSlice.actions.performAction('fixture:groupTalk');
    read();
    state().interactionSlice.actions.performAction('fixture:partWays');
    expect(state().world.currentTime).toBe(start + 60 * 60000);
    expect(state().world.regions['0-0']).toMatchObject({
      lastSimulatedTime: state().world.currentTime,
      activeBattles: [],
    });
    expect(state().poiSlice.pois[hunter]).toBeDefined();
    expect((state().poiSlice.pois[victim] as NonCellPoiNode).regionPosition).toEqual(contact);
    expect(state().ui.currentScreen).toBe('regionMap');
    expect(controller().hud.getState().paused).toBe(true);
  });
  it('uses the post-day-tick composition and never restores a POI removed during absence', () => {
    update((draft) => {
      (draft.poiSlice.pois[victim] as NonCellPoiNode).details.lifetimeDaysLeft = 1;
    });
    enterFixtureHub();
    read();
    state().world.actions.changeTime(24 * 60);
    expect(state().poiSlice.pois[victim]).toBeUndefined();
    state().world.actions.travelToPoi('0-0');
    expect(state().poiSlice.pois[victim]).toBeUndefined();
    expect(createRegionSimulation(state()).pois[victim]).toBeUndefined();
  });
  it('discards a saved battle if a day tick removes a side while the player is inside the inn', () => {
    const start = new Date('2069-05-10T23:57:00').getTime();
    prepareTimedBattle(start);
    update((draft) => {
      (draft.poiSlice.pois[victim] as NonCellPoiNode).details.lifetimeDaysLeft = 1;
    });
    const instance = controller();
    instance.togglePause();
    instance.advance(2 / GAME_MINUTES_PER_REAL_SECOND);
    instance.moveToPoi('fixtureHub');
    instance.confirmEntry();
    read();
    expect(state().world.regions['0-0']?.activeBattles).toHaveLength(1);
    state().world.actions.changeTime(10);
    expect(state().poiSlice.pois[victim]).toBeUndefined();
    expect(state().world.regions['0-0']?.activeBattles).toEqual([]);
    state().world.actions.travelToPoi('0-0');
    expect(state().ui.currentScreen).toBe('regionMap');
    expect(battleState(controller())).toEqual({
      currentTime: start + 12 * 60000,
      activeBattles: [],
      groupBattles: [],
      counts: [6, undefined],
    });
  });
  it('cancels the battle when a day tick removes a participant before the first volley', () => {
    update((draft) => {
      draft.world.currentTime = new Date('2069-05-10T23:55:00').getTime();
      const poi = draft.poiSlice.pois[hunter] as NonCellPoiNode;
      // prepare() задала агрессивное наблюдение за второй группой.
      poi.group!.awareness.observations[victim].until = draft.world.currentTime + 60 * 60000;
      (draft.poiSlice.pois[victim] as NonCellPoiNode).details.lifetimeDaysLeft = 1;
    });
    const instance = controller();
    instance.togglePause();
    instance.advance(4.5 / GAME_MINUTES_PER_REAL_SECOND);
    expect(instance.getSimulation().activeBattles).toHaveLength(1);
    instance.advance(0.5 / GAME_MINUTES_PER_REAL_SECOND);
    expect(state().world.regions['0-0']?.activeBattles).toEqual([]);
    expect(state().poiSlice.pois[victim]).toBeUndefined();
    const sim = instance.getSimulation();
    expect(sim.activeBattles).toEqual([]);
    expect(sim.groupBattles).toEqual([]);
    expect(sim.pois[hunter].group?.headcount).toBe(3);
    const position = sim.pois[hunter].position;
    instance.advance(1 / GAME_MINUTES_PER_REAL_SECOND);
    expect(sim.pois[hunter].position).not.toEqual(position);
  });
  it('keeps an active battle across midnight without replaying the world day', () => {
    update((draft) => {
      draft.world.currentTime = new Date('2069-05-10T23:55:00').getTime();
      // The prior prepare() observation is refreshed for this artificial clock setup.
      (draft.poiSlice.pois[hunter] as NonCellPoiNode).group!.awareness.observations[victim].until =
        draft.world.currentTime + 60 * 60000;
    });
    const start = state().world.currentTime;
    const instance = controller();
    instance.togglePause();
    instance.advance(8 / GAME_MINUTES_PER_REAL_SECOND);
    expect(state().world.currentTime).toBe(start + 5 * 60000);
    expect(instance.getSimulation().activeBattles).toHaveLength(1);
    expect(instance.getSimulation().activeBattles).toEqual(
      state().world.regions['0-0']?.activeBattles,
    );
    instance.advance(28 / GAME_MINUTES_PER_REAL_SECOND);
    instance.pause();
    expect(instance.getSimulation().pois[victim]).toBeUndefined();
    instance.navigate('strategicMap');
    expect(Math.abs(state().world.currentTime - (start + 36 * 60000))).toBeLessThanOrEqual(1);
    expect(state().poiSlice.pois[victim]).toBeUndefined();
    expect(state().world.regions['0-0']?.lastSimulatedTime).toBe(state().world.currentTime);
  });
});
