import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { useGameState } from '@/state/useGameState';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { configureGameRng, gameRng } from '@/systems/rolls/rng';
import { startRegionGame } from '@/systems/world/testRegionEntry';

import { RegionController } from './RegionController';
import { createFlockRoute } from './flockRoute';
import { createMapTransform } from './mapTransform';
import { renderRegionFrame } from './regionRenderer';
import { synchronizeRegion } from './regionWorld';

const state = useGameState.getState;

beforeEach(() => {
  startRegionGame();
});

afterEach(() => {
  vi.restoreAllMocks();
  configureGameRng({ mode: 'random' });
});

it('shows smoke over the hidden cache and keeps workshop smoke visible through identification', () => {
  const before = state();
  const sim = createRegionSimulation(before);
  sim.pois = {
    fixtureRegionCache: sim.pois.fixtureRegionCache,
    fixtureRegionWorkshop: sim.pois.fixtureRegionWorkshop,
  };
  const controller = new RegionController(sim, synchronizeRegion);
  const hud = controller.hud.getState;
  const effects = hud().poiEffects;
  expect(effects).toEqual([
    { id: 'fixtureRegionCache', type: 'smoke' },
    { id: 'fixtureRegionWorkshop', type: 'smoke' },
  ]);
  expect(hud().medallions).toMatchObject([
    { id: 'fixtureRegionWorkshop', discoveryState: 'unknown' },
  ]);
  controller.moveToPoi('fixtureRegionCache');
  expect(hud().target).toBeNull();
  controller.moveToPoi('fixtureRegionWorkshop');
  controller.advance(20);
  expect(hud().arrivedPoiId).toBe('fixtureRegionWorkshop');
  expect(hud().medallions).toContainEqual(
    expect.objectContaining({ id: 'fixtureRegionWorkshop', discoveryState: 'revealed' }),
  );
  expect(hud().poiEffects).toBe(effects);
  expect(state()).toBe(before);
});

it('respects an explicit revealed-only smoke effect', ({ onTestFinished }) => {
  const sim = createRegionSimulation(state());
  const workshop = sim.pois.fixtureRegionWorkshop;
  const template = POI_TEMPLATES[workshop.templateId];
  onTestFinished(() => {
    POI_TEMPLATES[workshop.templateId] = template;
  });
  POI_TEMPLATES[workshop.templateId] = {
    ...template,
    mapEffect: { type: 'smoke', visibility: 'revealed' },
  };
  sim.pois = { fixtureRegionWorkshop: workshop };
  const controller = new RegionController(sim, synchronizeRegion);
  expect(controller.hud.getState().poiEffects).toEqual([]);
  controller.moveToPoi('fixtureRegionWorkshop');
  controller.advance(20);
  expect(controller.hud.getState().poiEffects).toEqual([
    { id: 'fixtureRegionWorkshop', type: 'smoke' },
  ]);
});

it('drops the plume on the same step as a disappearing hidden source', () => {
  const snapshot = createRegionSimulation(state());
  const controller = new RegionController(snapshot, synchronizeRegion);
  const effects = controller.hud.getState().poiEffects;
  controller.togglePause();
  controller.advance(0.1);
  expect(controller.hud.getState().poiEffects).toBe(effects);
  delete snapshot.pois.fixtureRegionCache;
  controller.advance(0.1);
  expect(controller.hud.getState().poiEffects).toEqual([
    { id: 'fixtureRegionWorkshop', type: 'smoke' },
  ]);
});

const node = () => ({ style: { setProperty: vi.fn() } }) as unknown as HTMLElement;

it('positions a visible effect even when the source has no medallion', () => {
  const effect = node();
  renderRegionFrame(
    {
      party: node(),
      radius: node(),
      destination: node(),
      pois: new Map(),
      effects: new Map([['hidden', effect]]),
    },
    { partyPosition: { x: 0, y: 0 }, target: null, poiPositions: { hidden: { x: 400, y: 832 } } },
    createMapTransform({ width: 1600, height: 1600 }, { width: 1600, height: 900 }),
  );
  expect(effect.style.transform).toContain('translate3d(400px, 468px, 0)');
});

it('uses one projection for a moving effect and its medallion, including after a resize', () => {
  const effect = node();
  const medallion = node();
  const elements = {
    party: node(),
    radius: node(),
    destination: node(),
    pois: new Map([['source', medallion]]),
    effects: new Map([['source', effect]]),
  };
  const region = { width: 1600, height: 1600 };
  const frame = {
    partyPosition: { x: 0, y: 0 },
    target: null,
    poiPositions: { source: { x: 400, y: 832 } },
  };
  renderRegionFrame(elements, frame, createMapTransform(region, { width: 1600, height: 900 }));
  expect(effect.style.transform).toContain('translate3d(400px, 468px, 0)');
  expect(medallion.style.setProperty).toHaveBeenCalledWith('--x', '400px');
  expect(medallion.style.setProperty).toHaveBeenCalledWith('--y', '468px');
  frame.poiPositions.source.x += 50;
  renderRegionFrame(elements, frame, createMapTransform(region, { width: 800, height: 600 }));
  expect(effect.style.transform).toContain('translate3d(225px, 309px, 0)');
  expect(medallion.style.setProperty).toHaveBeenCalledWith('--x', '225px');
  expect(medallion.style.setProperty).toHaveBeenCalledWith('--y', '309px');
  renderRegionFrame(
    elements,
    {
      ...frame,
      target: { type: 'poi', poiId: 'source' },
      poiPositions: { source: { ...frame.poiPositions.source, velocity: { x: 10, y: -16 } } },
    },
    createMapTransform(region, { width: 800, height: 600 }),
  );
  expect(elements.destination.hidden).toBe(true);
  expect(elements.party.style.setProperty).toHaveBeenCalledWith('--to-x', '225px');
  expect(elements.party.style.setProperty).toHaveBeenCalledWith('--to-y', '309px');
  expect(medallion.style.setProperty).toHaveBeenCalledWith('--dx', '5px');
  expect(medallion.style.setProperty).toHaveBeenCalledWith('--dy', '-4.5px');
  expect(medallion.style.setProperty).not.toHaveBeenCalledWith('--to-x', expect.anything());
  expect(medallion.style.setProperty).not.toHaveBeenCalledWith('--to-y', expect.anything());
  renderRegionFrame(
    elements,
    {
      ...frame,
      target: { type: 'point', position: { x: 500, y: 960 } },
    },
    createMapTransform(region, { width: 800, height: 600 }),
  );
  expect(elements.destination.hidden).toBe(false);
  expect(elements.destination.style.transform).toContain('translate3d(250px, 345px, 0)');
});

it('chooses a side and two independent heights for each crossing', () => {
  vi.spyOn(crypto, 'getRandomValues')
    .mockReturnValueOnce(new Uint8Array([0, 255, 0]))
    .mockReturnValueOnce(new Uint8Array([255, 0, 255]));
  expect(createFlockRoute()).toEqual({ fromRight: true, start: 90, end: 10 });
  expect(createFlockRoute()).toEqual({ fromRight: false, start: 10, end: 90 });
});

it('keeps the same route, encounters and next gameplay roll with and without flights', () => {
  const initial = state();
  const run = (withFlights: boolean) => {
    useGameState.setState(initial, true);
    configureGameRng({ mode: 'seeded', seed: 812 });
    const controller = new RegionController(createRegionSimulation(state()), synchronizeRegion);
    controller.moveToPoint({ x: 1400, y: 1300 });
    for (let i = 0; i < 12; i++) {
      if (withFlights) createFlockRoute();
      controller.advance(1);
    }
    return { snapshot: controller.getSimulation(), nextRoll: gameRng() };
  };
  expect(run(true)).toEqual(run(false));
});
