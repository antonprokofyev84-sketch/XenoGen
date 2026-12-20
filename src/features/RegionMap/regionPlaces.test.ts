import { produce } from 'immer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { CONTEXT_EXIT_FRAMES } from '@/data/initial/interactionExits';
import { GAME_MINUTES_PER_REAL_SECOND } from '@/data/region.rules';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { buildActionContext } from '@/systems/interaction/actionContext';
import { createRegionPlace } from '@/systems/region/createRegionPlace';
import { createRegionPoiSnapshot, createRegionSimulation } from '@/systems/region/snapshot';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { resolveLocationPresentation } from '@/systems/world/locationPresentation';
import { applyRegionPoisDraft } from '@/systems/world/regionSimulation';
import type { RegionPoiSnapshot } from '@/types/region.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';
import { getNextTimeOfDayStart } from '@/utils/timeOfDay';

import { RegionController } from './RegionController';
import { synchronizeRegion } from './regionWorld';

const state = useGameState.getState;
const node = (id: string) => state().poiSlice.pois[id] as NonCellPoiNode;
const links = (id: string) =>
  state().poiSlice.pois['0-0'].childPoiIds.filter((child) => child === id);
const workshop = 'fixtureRegionWorkshop';
const applyBackground = (snapshot: RegionPoiSnapshot) =>
  useGameState.setState(
    produce(state(), (draft: StoreState) => applyRegionPoisDraft(draft, snapshot)),
  );
const leave = (actionId: string) => {
  while (state().interactionSlice.currentInteraction?.currentEntry) {
    state().interactionSlice.actions.continueInteraction();
  }
  state().interactionSlice.actions.performAction(actionId);
  expect(state().ui.currentScreen).toBe('regionMap');
};

beforeEach(() => {
  configureGameRng({ mode: 'seeded', seed: 812 });
  useGameState.setState(useGameState.getInitialState(), true);
  state().characters.actions.resetProtagonist();
  state().world.actions.startNewGame();
});

afterEach(() => configureGameRng({ mode: 'random' }));

it('discovers and enters one of two new places before the first slot sync', ({
  onTestFinished,
}) => {
  const sim = createRegionSimulation(state());
  const controller = new RegionController(sim, synchronizeRegion);
  const start = state().world.currentTime;
  const position = { x: sim.partyPosition.x + 36, y: sim.partyPosition.y };
  const changes = vi.fn();
  onTestFinished(useGameState.subscribe(changes));
  configureGameRng({ mode: 'seeded', seed: 31 });
  const first = createRegionPlace(sim, {
    templateId: workshop,
    position,
    discoveryDifficulty: 0,
    lifetimeDaysLeft: 2,
    regionLevelOverrides: { techLevel: 8, prosperity: 0 },
  });
  const second = createRegionPlace(sim, {
    templateId: workshop,
    position: { x: 1400, y: 1400 },
    regionLevelOverrides: { techLevel: 4 },
  });
  expect(gameRng()).toBe(createSeededRng(31)());
  expect(first).not.toBe(second);
  expect(sim.pois[second]).toMatchObject({
    templateId: workshop,
    discovery: 'hidden',
    discoveryDifficulty: 100,
    lifetimeDaysLeft: null,
  });
  expect(controller.getRenderFrame().poiPositions[first]).toMatchObject(position);
  sim.scout.minutesLeft = 0.1;
  controller.setSpeed(1);
  controller.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
  expect(controller.hud.getState().medallions).toContainEqual({
    id: first,
    templateId: workshop,
    discovery: 'revealed',
  });
  expect(controller.hud.getState().smokeSources).toContain(first);
  expect(controller.hud.getState().smokeSources).toContain(second);
  expect(controller.hud.getState().medallions.map((poi) => poi.id)).not.toContain(second);
  controller.moveToPoi(first);
  controller.advance(10);
  expect(controller.hud.getState()).toMatchObject({ arrivedPoiId: first, entryBlock: undefined });
  expect(changes).not.toHaveBeenCalled();
  expect(state().world.currentTime).toBe(start);
  expect(node(first)).toBeUndefined();
  expect(node(second)).toBeUndefined();

  controller.confirmEntry();
  expect(changes).toHaveBeenCalledTimes(1);
  expect(state().world.currentTime).toBeGreaterThan(start);
  expect(state().party.currentPartyPosition).toBe(first);
  expect(state().interactionSlice.currentInteraction).toMatchObject({
    poiId: first,
    activeFrameId: workshop,
  });
  expect(node(first)).toMatchObject({
    id: first,
    templateId: workshop,
    rootCellId: '0-0',
    parentId: '0-0',
    regionPosition: position,
    details: { discovery: 'revealed', discoveryDifficulty: 0, lifetimeDaysLeft: 2 },
  });
  expect(node(second).details.discovery).toBe('hidden');
  const hud = () => resolveLocationPresentation(state(), first).levels;
  const original = resolveLocationPresentation(state(), workshop).levels;
  expect(hud()).toEqual({ ...original, techLevel: 8, prosperity: 0 });
  expect(buildActionContext(state()).regionLevels).toEqual(hud());
  expect(resolveLocationPresentation(state(), second).levels).toEqual({
    ...original,
    techLevel: 4,
  });
  state().poiSlice.actions.modifyCellRegionParameter('0-0', 'contamination', 100);
  state().poiSlice.actions.modifyCellRegionParameter('0-0', 'techLevel', 100);
  expect(hud()).toMatchObject({ techLevel: 8, prosperity: 0 });
  expect(hud()?.contamination).not.toBe(original?.contamination);
  expect(buildActionContext(state()).regionLevels).toEqual(hud());

  leave('fixture:leaveSite');
  const reopened = createRegionSimulation(state());
  expect(reopened.pois[first]).toMatchObject({
    templateId: workshop,
    discovery: 'revealed',
    regionLevelOverrides: { techLevel: 8, prosperity: 0 },
  });
  state().world.actions.synchronizeRegion(reopened);
  expect(node(first).details.visitedTimes).toBe(1);
  expect(node(first).details.lifetimeDaysLeft).toBe(2);
  expect(node(second).details.visitedTimes).toBe(0);
  expect(links(first)).toEqual([first]);
  expect(links(second)).toEqual([second]);
});

it('overrides template levels and modifiers independently, including zero', () => {
  const sim = createRegionSimulation(state());
  const templateId = 'fixtureDecaySite';
  const standard = createRegionPlace(sim, { templateId, position: { x: 1200, y: 1200 } });
  const overrides = { techLevel: 0, contamination: 1 };
  const id = createRegionPlace(sim, {
    templateId,
    position: sim.partyPosition,
    regionLevelOverrides: overrides,
  });
  state().world.actions.synchronizeRegion(sim);
  const levels = { prosperity: 3, techLevel: 6, contamination: 2, threat: 0 };
  expect(resolveLocationPresentation(state(), standard).levels).toEqual(levels);
  expect(resolveLocationPresentation(state(), id).levels).toEqual({ ...levels, ...overrides });
});

it('respects a template schedule before the new place has a world node', () => {
  state().world.actions.changeTime(14 * 60);
  const sim = createRegionSimulation(state());
  const id = createRegionPlace(sim, {
    templateId: workshop,
    position: sim.partyPosition,
    discovery: 'unknown',
  });
  const controller = new RegionController(sim, synchronizeRegion);
  controller.moveToPoi(id);
  expect(controller.hud.getState()).toMatchObject({ arrivedPoiId: id, entryBlock: 'closed' });
  controller.confirmEntry();
  expect(node(id)).toBeUndefined();
  expect(state().ui.currentScreen).toBe('regionMap');
});

it('protects an occupied expiring place until exit and never reuses its ID', () => {
  const sim = createRegionSimulation(state());
  const id = createRegionPlace(sim, {
    templateId: workshop,
    position: sim.partyPosition,
    discovery: 'revealed',
    lifetimeDaysLeft: 1,
  });
  const controller = new RegionController(sim, synchronizeRegion);
  controller.moveToPoi(id);
  controller.confirmEntry();
  state().interactionSlice.actions.continueInteraction();
  state().world.actions.changeTime(24 * 60);
  expect(node(id).pendingRemoval).toBe(true);
  expect(links(id)).toEqual([id]);
  expect(state().party.currentPartyPosition).toBe(id);
  expect(state().interactionSlice.currentInteraction?.activeFrameId).toBe(
    CONTEXT_EXIT_FRAMES.poiPendingRemoval,
  );
  leave('system:leavePoi');
  expect(createRegionSimulation(state()).pois[id]).toBeUndefined();
  state().world.actions.changeTime(24 * 60);
  expect(node(id)).toBeUndefined();
  expect(links(id)).toEqual([]);
  const next = createRegionSimulation(state());
  expect(createRegionPlace(next, { templateId: workshop, position: next.partyPosition })).not.toBe(
    id,
  );
});

it('applies the same day tick to places created exactly at midnight on either map path', () => {
  const sim = createRegionSimulation(state());
  const midnight = getNextTimeOfDayStart(sim.currentTime, 'late_night');
  const place = { templateId: workshop, position: sim.partyPosition, lifetimeDaysLeft: 2 };
  sim.currentTime = midnight;
  const active = createRegionPlace(sim, place);
  state().world.actions.synchronizeRegion(sim);
  expect(node(active).details.lifetimeDaysLeft).toBe(1);

  // После синхронизации в полночь этот же дневной тик уже прошёл.
  const next = createRegionSimulation(state());
  const after = createRegionPlace(next, place);
  state().world.actions.synchronizeRegion(next);
  expect(node(after).details.lifetimeDaysLeft).toBe(2);

  state().world.actions.changeTime(25 * 60);
  const snapshot = createRegionPoiSnapshot(state(), '0-0');
  const background = createRegionPlace(snapshot, {
    ...place,
    createdAt: getNextTimeOfDayStart(midnight, 'late_night'),
  });
  applyBackground(snapshot);
  expect(node(background).details.lifetimeDaysLeft).toBe(1);
});

it('counts local calendar days when spring nights are shorter than 24 hours', () => {
  const evening = new Date(2070, 2, 30, 21).getTime();
  const morning = new Date(2070, 2, 31, 8).getTime();
  useGameState.setState(
    produce(state(), (draft: StoreState) => {
      draft.world.currentTime = morning;
    }),
  );
  const snapshot = createRegionPoiSnapshot(state(), '0-0');
  const id = createRegionPlace(snapshot, {
    templateId: workshop,
    position: { x: 30, y: 40 },
    createdAt: evening,
    lifetimeDaysLeft: 2,
  });
  applyBackground(snapshot);
  expect(node(id).details.lifetimeDaysLeft).toBe(1);
});

it('counts day boundaries since each background event without replaying world ticks', () => {
  state().world.actions.changeTime(48 * 60);
  const snapshot = createRegionPoiSnapshot(state(), '0-0');
  const time = state().world.currentTime;
  const place = { templateId: workshop, position: { x: 30, y: 40 }, lifetimeDaysLeft: 2 };
  const recent = createRegionPlace(snapshot, { ...place, createdAt: time - 12 * 3_600_000 });
  const expired = createRegionPlace(snapshot, { ...place, createdAt: time - 36 * 3_600_000 });
  const cellLevels = resolveLocationPresentation(state(), '0-0').levels;
  applyBackground(snapshot);
  expect(state().world.currentTime).toBe(time);
  expect(resolveLocationPresentation(state(), '0-0').levels).toEqual(cellLevels);
  expect(node(recent).details.lifetimeDaysLeft).toBe(1);
  expect(links(recent)).toEqual([recent]);
  expect(node(expired)).toBeUndefined();
  expect(links(expired)).toEqual([]);
  const next = createRegionSimulation(state());
  state().world.actions.synchronizeRegion(next);
  expect(node(recent).details.lifetimeDaysLeft).toBe(1);
  expect(createRegionPlace(next, place)).not.toBe(expired);
});
