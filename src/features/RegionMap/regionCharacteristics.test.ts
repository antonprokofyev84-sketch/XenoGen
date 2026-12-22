import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE } from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { applyPlayerTestSettings, synchronizeRegion } from '@/features/RegionMap/regionWorld';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { buildActionContext } from '@/systems/interaction/actionContext';
import { createRegionActors } from '@/systems/region/actors';
import { advanceGroupAwareness } from '@/systems/region/groupAwareness';
import { noticePlayerByGroup } from '@/systems/region/groupEncounters';
import { groupSpeed } from '@/systems/region/groupMovement';
import * as reactions from '@/systems/region/groupReaction';
import { resolvePlayerRegionProfile } from '@/systems/region/playerProfile';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { createPoiNode } from '@/systems/world/initialWorldFactory';
import { resolveLocationPresentation } from '@/systems/world/locationPresentation';
import type { CellNode, NonCellPoiNode } from '@/types/worldNode.types';

const state = () => useGameState.getState();
const update = (operation: (draft: StoreState) => void) =>
  useGameState.setState(produce(state(), operation));
const read = () => {
  while (state().interactionSlice.currentInteraction?.currentEntry)
    state().interactionSlice.actions.continueInteraction();
};
beforeEach(() => {
  configureGameRng({ mode: 'seeded', seed: 812 });
  useGameState.setState(useGameState.getInitialState(), true);
  state().characters.actions.resetProtagonist();
  state().world.actions.startNewGame();
});
afterEach(() => {
  vi.restoreAllMocks();
  configureGameRng({ mode: 'random' });
});

describe('Instance regional levels and derived characteristics', () => {
  it('creates population for an inhabited place without turning it into a mobile group', () => {
    const cell = state().poiSlice.pois['0-0'] as CellNode;
    const site = { id: 'den', parentId: cell.id, templateId: 'fixtureDogDen', details: {} };
    const population = { headcount: 10, maxHeadcount: 15 };
    const den = createPoiNode(site, cell, { category: 'lair', population });
    expect(den.population).toEqual(population);
    expect(den.population).not.toBe(population);
    expect(den.group).toBeUndefined();
    expect(state().poiSlice.pois.fixtureHub).not.toHaveProperty('population');
  });

  it('keeps losses local to one instance through a POI visit and background simulation', () => {
    const template = POI_TEMPLATES.fixtureAggressiveGroup;
    update((draft) => {
      const cell = draft.poiSlice.pois['0-0'] as CellNode;
      draft.poiSlice.pois.copy = createPoiNode(
        {
          id: 'copy',
          templateId: 'fixtureAggressiveGroup',
          parentId: cell.id,
          regionPosition: { x: 1400, y: 1400 },
          details: { discoveryState: 'revealed' },
        },
        cell,
        { ...template, population: { headcount: 3, maxHeadcount: 5 } },
      );
      cell.childPoiIds.push('copy');
    });
    const stored = () => state().poiSlice.pois.fixtureAggressiveGroup as NonCellPoiNode;
    const sim = createRegionSimulation(state());
    const poi = sim.pois.fixtureAggressiveGroup;
    // Новая игра размещает отряд из трёх бойцов.
    const group = poi.group!;
    expect(group).toMatchObject({ headcount: 3, maxHeadcount: 3 });
    expect(sim.pois.copy.group).toMatchObject({ headcount: 3, maxHeadcount: 5 });
    expect(poi.regionLevelOverrides).toEqual(stored().regionLevelOverrides);
    expect(poi.regionLevelOverrides).not.toBe(stored().regionLevelOverrides);
    expect(group).not.toHaveProperty('regionLevels');
    expect(stored().group).not.toHaveProperty('regionLevels');
    expect(stored().group).not.toHaveProperty('headcount');
    const { fighterPower, maxStamina, detection } = group;
    group.headcount = 1;
    expect(stored().population).toEqual({ headcount: 3, maxHeadcount: 3 });
    const actors = createRegionActors(sim.pois);
    expect(actors.fixtureAggressiveGroup.power).toBe(fighterPower);
    expect(actors.copy.power).toBe(3 * fighterPower);
    expect(groupSpeed(poi)).toBeCloseTo(32 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE);
    expect(groupSpeed(sim.pois.copy)).toBeCloseTo(31 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE);

    sim.partyPosition = { ...sim.pois.fixtureHub.position };
    state().world.actions.synchronizeRegion(sim, { type: 'enterPoi', poiId: 'fixtureHub' });
    expect(state().party.currentPartyPosition).toBe('fixtureHub');
    expect(stored().population).toEqual({ headcount: 1, maxHeadcount: 3 });
    read();
    state().world.actions.changeTime(1);
    state().world.actions.travelToPoi('0-0');
    const reopened = createRegionSimulation(state());
    expect(reopened.pois.fixtureAggressiveGroup.regionLevelOverrides).toEqual(
      poi.regionLevelOverrides,
    );
    expect(reopened.pois.fixtureAggressiveGroup.group).toMatchObject({
      headcount: 1,
      maxHeadcount: 3,
      fighterPower,
      maxStamina,
      detection,
    });
    expect(reopened.pois.copy.group).toMatchObject({ headcount: 3, maxHeadcount: 5 });
    expect(createRegionActors(reopened.pois).fixtureAggressiveGroup.power).toBe(fighterPower);
    expect(groupSpeed(reopened.pois.fixtureAggressiveGroup)).toBeCloseTo(groupSpeed(poi));
    expect(template.population).toEqual({ headcount: 3 });
  });

  it('shares priority scores with open contact, persists them, and refreshes only on observation', () => {
    state().party.actions.setRegionTestSettings({ playerPower: 2.5, playerProsperity: 9 });
    const sim = createRegionSimulation(state());
    sim.currentTime += 5 * 60000;
    advanceGroupAwareness(sim.pois, 5, sim.currentTime, sim);
    // fixtureAggressiveGroup имеет detection и гарантированно замечает игрока рядом со стартом.
    const mapScore =
      sim.pois.fixtureAggressiveGroup.group!.awareness.observations.$player.priorityScore;
    state().world.actions.synchronizeRegion(sim);
    const score = () => {
      const poi = state().poiSlice.pois.fixtureAggressiveGroup as NonCellPoiNode;
      // Запись создана успешным наблюдением выше и не истекает в этом синхронном сценарии.
      return poi.group!.awareness.observations.$player.priorityScore;
    };
    expect(score()).toBe(mapScore);
    update((draft) =>
      noticePlayerByGroup(draft, draft.poiSlice.pois.fixtureAggressiveGroup as NonCellPoiNode),
    );
    expect(score()).toBe(mapScore);
    state().party.actions.setRegionTestSettings({ playerPower: 1000, playerProsperity: 0 });
    const reopened = createRegionSimulation(state());
    // Пересборка сохраняет память существующей мобильной группы.
    expect(
      reopened.pois.fixtureAggressiveGroup.group!.awareness.observations.$player.priorityScore,
    ).toBe(mapScore);
    update((draft) =>
      noticePlayerByGroup(draft, draft.poiSlice.pois.fixtureAggressiveGroup as NonCellPoiNode),
    );
    expect(score()).toBeLessThan(mapScore);
  });
  it('freezes two copies once, gives a later copy new levels, and shares the source between map, POI and Actions', () => {
    const template = { ...POI_TEMPLATES.fixtureCaravan, regionLevelModifiers: { threat: 2 } };
    const add = (draft: StoreState, id: string) => {
      const cell = draft.poiSlice.pois['0-0'] as CellNode;
      draft.poiSlice.pois[id] = createPoiNode(
        {
          id,
          templateId: 'fixtureCaravan',
          parentId: '0-0',
          regionPosition: { x: 600, y: 600 },
          details: { discoveryState: 'revealed' },
        },
        cell,
        template,
      );
      cell.childPoiIds.push(id);
    };
    update((draft) => {
      (draft.poiSlice.pois['0-0'] as CellNode).details.regionParameters.threat = 500;
      add(draft, 'copyA');
      add(draft, 'copyB');
    });
    const a = state().poiSlice.pois.copyA as NonCellPoiNode;
    const b = state().poiSlice.pois.copyB as NonCellPoiNode;
    expect(a.regionLevelOverrides).toEqual({
      threat: 7,
      techLevel: 2,
      prosperity: 3,
      contamination: 0,
    });
    expect(a.regionLevelOverrides).not.toBe(b.regionLevelOverrides);
    update((draft) => {
      (draft.poiSlice.pois['0-0'] as CellNode).details.regionParameters = {
        threat: 300,
        techLevel: 700,
        prosperity: 100,
        contamination: 400,
      };
      add(draft, 'copyC');
    });
    expect((state().poiSlice.pois.copyC as NonCellPoiNode).regionLevelOverrides).toEqual({
      threat: 5,
      techLevel: 7,
      prosperity: 1,
      contamination: 4,
    });
    expect(resolveLocationPresentation(state(), 'copyA').regionLevels).toEqual(
      a.regionLevelOverrides,
    );
    expect(resolveLocationPresentation(state(), 'copyB').regionLevels).toEqual(
      a.regionLevelOverrides,
    );
    expect(resolveLocationPresentation(state(), 'fixtureHub').regionLevels?.threat).toBe(3);
    const sim = createRegionSimulation(state());
    expect(createRegionActors(sim.pois).copyA.power).toBeCloseTo(4 ** (7 / 9) * 4 ** (2 / 9));
    sim.partyPosition = { ...sim.pois.copyA.position };
    state().world.actions.synchronizeRegion(sim, { type: 'enterPoi', poiId: 'copyA' });
    expect(state().party.currentPartyPosition).toBe('copyA');
    expect(buildActionContext(state()).regionLevels).toEqual(a.regionLevelOverrides);
    expect(resolveLocationPresentation(state(), 'copyA').regionLevels).toEqual(
      a.regionLevelOverrides,
    );
  });

  it('derives stealth only when the author did not specify difficulty, preserving explicit zero', () => {
    const cell = state().poiSlice.pois['0-0'] as CellNode;
    const base = { id: 'test', templateId: 'fixtureCaravan', parentId: '0-0', details: {} };
    expect(
      createPoiNode(base, cell, POI_TEMPLATES.fixtureCaravan).details.discoveryDifficulty,
    ).toBe(13);
    expect(
      createPoiNode(
        { ...base, details: { discoveryDifficulty: 0 } },
        cell,
        POI_TEMPLATES.fixtureCaravan,
      ).details.discoveryDifficulty,
    ).toBe(0);
    expect(
      createPoiNode(base, cell, {
        ...POI_TEMPLATES.fixtureCaravan,
        details: { discoveryDifficulty: 0 },
      }).details.discoveryDifficulty,
    ).toBe(0);
  });
});

describe('Player test settings', () => {
  it.each([0, -1, NaN, Infinity])(
    'rejects invalid power %s at the public command',
    (playerPower) => {
      expect(state().party.actions.setRegionTestSettings({ playerPower })).toBe(false);
      expect(state().party.regionTestSettings).toEqual({ playerPower: 1 });
    },
  );
  it.each([-1, 10, 0.5, NaN])(
    'rejects invalid prosperity %s at the public command',
    (playerProsperity) => {
      expect(state().party.actions.setRegionTestSettings({ playerProsperity })).toBe(false);
    },
  );
  it('preserves fractional power and prosperity through entry, exit and inventory changes, then restores automatic prosperity', () => {
    expect(
      state().party.actions.setRegionTestSettings({ playerPower: 2.5, playerProsperity: 0 }),
    ).toBe(true);
    expect(resolvePlayerRegionProfile(state())).toMatchObject({ power: 2.5, prosperity: 0 });
    state().party.actions.setRegionTestSettings({ playerProsperity: 9 });
    const sim = createRegionSimulation(state());
    sim.partyPosition = { ...sim.pois.fixtureHub.position };
    state().world.actions.synchronizeRegion(sim, { type: 'enterPoi', poiId: 'fixtureHub' });
    expect(resolvePlayerRegionProfile(state())).toMatchObject({ power: 2.5, prosperity: 9 });
    update((draft) => {
      for (const container of Object.values(draft.inventory.containers)) container.money += 10000;
    });
    expect(resolvePlayerRegionProfile(state()).prosperity).toBe(9);
    read();
    state().world.actions.travelToPoi('0-0');
    expect(createRegionSimulation(state()).playerProfile).toMatchObject({
      power: 2.5,
      prosperity: 9,
    });
    expect(state().party.actions.setRegionTestSettings({ playerProsperity: null })).toBe(true);
    expect(resolvePlayerRegionProfile(state()).prosperity).toBe(3);
  });

  it('updates the live snapshot without a new observation, reroll or lost route', () => {
    update((draft) => {
      // Bootstrap creates the regional runtime.
      draft.world.regions['0-0']!.movementTarget = { type: 'point', position: { x: 1000, y: 832 } };
      const poi = draft.poiSlice.pois.fixtureAggressiveGroup as NonCellPoiNode;
      // Bootstrap создал память; запись после завершившегося поиска ещё действует.
      poi.group!.awareness.observations.$player = {
        priorityScore: 0,
        reaction: 'aggressive',
        lastSeenAt: draft.world.currentTime - 20 * 60000,
        until: draft.world.currentTime + 30 * 60000,
        lastKnownPosition: { x: 600, y: 800 },
      };
    });
    const controller = new RegionController(createRegionSimulation(state()), synchronizeRegion);
    const before = structuredClone(controller.getSimulation().pois);
    const { world, poiSlice } = state();
    configureGameRng({ mode: 'seeded', seed: 71 });
    controller.updatePlayerProfile(() =>
      applyPlayerTestSettings({ playerPower: 3.25, playerProsperity: 9 }),
    );
    expect(state().world).toBe(world);
    expect(state().poiSlice).toBe(poiSlice);
    expect(controller.getSimulation().playerProfile).toMatchObject({ power: 3.25, prosperity: 9 });
    expect(controller.getSimulation().pois).toEqual(before);
    expect(controller.hud.getState()).toMatchObject({
      paused: true,
      target: { type: 'point', position: { x: 1000, y: 832 } },
    });
    expect(gameRng()).toBe(createSeededRng(71)());
  });

  it.each(['map', 'contact'] as const)(
    'uses the same derived NPC power and player override during %s',
    (operation) => {
      state().party.actions.setRegionTestSettings({ playerPower: 2.5 });
      update((draft) => {
        // Мобильная группа создана при старте игры.
        (draft.poiSlice.pois.fixtureAggressiveGroup as NonCellPoiNode).population!.headcount = 2;
      });
      const spy = vi.spyOn(reactions, 'rollGroupReaction').mockReturnValue('neutral');
      if (operation === 'map') {
        const sim = createRegionSimulation(state());
        sim.pois.fixtureAggressiveGroup.position = { ...sim.partyPosition };
        advanceGroupAwareness(sim.pois, 5, sim.currentTime + 5 * 60000, sim);
      } else
        update((draft) => {
          noticePlayerByGroup(draft, draft.poiSlice.pois.fixtureAggressiveGroup as NonCellPoiNode);
        });
      expect(
        spy.mock.calls.some(
          ([, , observerPower, targetPower]) =>
            Math.abs(observerPower - 2 * 4 ** (3 / 9)) < 1e-10 && targetPower === 2.5,
        ),
      ).toBe(true);
    },
  );
});
