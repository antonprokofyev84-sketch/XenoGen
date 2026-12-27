import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { GAME_MINUTES_PER_REAL_SECOND } from '@/data/region.rules';
import {
  battlefield,
  battlefieldId,
  battlefieldSeed,
  controller,
  hunter,
  prepareBattlefield,
  prepareTimedBattle,
  read,
  startBattleWorld,
  state,
  update,
  victim,
} from '@/features/RegionMap/testRegionBattle';
import type { BattlePoi } from '@/features/RegionMap/testRegionBattle';
import { useGameState } from '@/state/useGameState';
import { buildActionContext } from '@/systems/interaction/actionContext';
import { resolveInteractionOptions } from '@/systems/interaction/resolveOptions';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { configureGameRng } from '@/systems/rolls/rng';
import { resolveLocationPresentation } from '@/systems/world/locationPresentation';
import { enterFixtureHub, setFixturePopulationTemplate } from '@/systems/world/testRegionEntry';
import type { NonCellPoiNode } from '@/types/worldNode.types';

/**
 * Доводит один сценарий до первого залпа двумя путями. На карте время считает
 * контроллер, внутри таверны — мировые часы и фоновый расчёт при синхронизации.
 */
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
beforeEach(startBattleWorld);
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Battlefield creation, visits and lifetime', () => {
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
    expect(reopened.getSimulation().battleTickResults).toEqual([]);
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
        // При seed 43 обе стороны теряют по одному бойцу.
        const poi = draft.poiSlice.pois[hunter] as BattlePoi;
        poi.population.headcount = 3;
        poi.regionLevelOverrides.prosperity = 8;
      });
      const simulation = advanceToFirstVolley(path, 43);
      expect(simulation.pois[hunter].group?.headcount).toBe(expected);
      expect(state().poiSlice.pois[victim]).toBeUndefined();
      // Уровень места учитывает обе потери даже при успешном пополнении победителя.
      expect(battlefield().regionLevelOverrides?.prosperity).toBe(6);
      expect(state().poiSlice.pois[hunter]).toMatchObject({
        population: { headcount: expected, maxHeadcount: 3 },
      });
      const survivors = createRegionSimulation(state()).pois[hunter].group;
      expect(survivors?.headcount).toBe(expected);
      expect(survivors).not.toHaveProperty('maxHeadcount');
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
          poi.group.shelterId = hub.id;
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
});
