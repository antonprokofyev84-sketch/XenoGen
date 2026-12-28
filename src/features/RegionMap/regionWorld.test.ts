import { produce } from 'immer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { QUEST_DEFINITIONS } from '@/data/initial/quests';
import { PLAYER_REGION_SPEED, REGION_POI_CONTACT_DISTANCE } from '@/data/region.rules';
import { useGameState } from '@/state/useGameState';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { configureGameRng, gameRng } from '@/systems/rolls/rng';
import { startRegionGame } from '@/systems/world/testRegionEntry';
import type { NonCellPoiNode } from '@/types/worldNode.types';

import { RegionController } from './RegionController';
import { synchronizeRegion } from './regionWorld';

const state = () => useGameState.getState();
const controller = () => new RegionController(createRegionSimulation(state()), synchronizeRegion);

// Вдали от патрулей перехват игрока не прерывает проверку синхронизации боёв NPC.
function remoteCamp() {
  const sim = createRegionSimulation(state());
  sim.partyPosition = { x: 0, y: 0 };
  return new RegionController(sim, synchronizeRegion);
}

beforeEach(() => {
  startRegionGame();
  state().ui.goToScreen('regionMap');
});

afterEach(() => configureGameRng({ mode: 'random' }));

it('offers and confirms entry exactly at the contact boundary', () => {
  const sim = createRegionSimulation(state());
  const { x, y } = sim.pois.fixtureHub.position;
  sim.partyPosition = { x: x + REGION_POI_CONTACT_DISTANCE, y };
  const instance = new RegionController(sim, synchronizeRegion);
  instance.moveToPoi('fixtureHub');
  expect(instance.hud.getState().arrivedPoiId).toBe('fixtureHub');
  instance.confirmEntry();
  expect(state().party.currentPartyPosition).toBe('fixtureHub');
});

it('keeps route changes, arrival and interrupted rest local until opening the overview', () => {
  const instance = controller();
  const before = state();
  const { x, y } = instance.getSimulation().partyPosition;
  const destination = { x: x + 40, y };
  const changes = vi.fn();
  const unsubscribe = useGameState.subscribe(changes);
  instance.setTravelMode('stealth');
  instance.moveToPoint(destination);
  instance.advance(0.2);
  instance.pause();
  instance.setTravelMode('normal');
  instance.togglePause();
  instance.advance(2);
  expect(instance.hud.getState()).toMatchObject({ paused: true, target: null });
  expect(instance.getSimulation().partyPosition).toEqual(destination);
  instance.makeCamp();
  instance.rest(60);
  instance.advance(1 / 60);
  instance.stopRest();
  instance.packCamp();
  expect(instance.hud.getState().camp).toBeNull();
  expect(state()).toBe(before);
  instance.navigate('strategicMap');
  unsubscribe();
  expect(changes).toHaveBeenCalledTimes(1);
  expect(state().ui.currentScreen).toBe('strategicMap');
  expect(state().world.regions['0-0']).toMatchObject({ partyPosition: destination, camp: null });
});

it('keeps combat and rest local until noon and commits all losses with the slot change', () => {
  const instance = remoteCamp();
  const before = state();
  const changes = vi.fn();
  const unsubscribe = useGameState.subscribe(changes);
  instance.makeCamp();
  instance.rest(60);
  for (let i = 0; i < 60; i++) instance.advance(1 / 60);
  expect(instance.hud.getState()).toMatchObject({ paused: true, camp: { type: 'idle' } });
  const losses = instance.getSimulation().defeatedPoiIds;
  expect(losses.length).toBeGreaterThan(0);
  for (const id of losses) {
    expect(instance.getSimulation().pois[id]).toBeUndefined();
    expect(state().poiSlice.pois[id]).toBeDefined();
  }
  instance.rest(180);
  instance.advance(179 / 60);
  expect(state()).toBe(before);
  expect(changes).not.toHaveBeenCalled();
  instance.advance(1 / 60);
  unsubscribe();
  expect(changes).toHaveBeenCalledTimes(1);
  expect(state().world.currentTime).toBe(before.world.currentTime + 240 * 60_000);
  expect(state().poiSlice.pois.fixtureHub).toBe(before.poiSlice.pois.fixtureHub);
  for (const id of losses) expect(state().poiSlice.pois[id]).toBeUndefined();
  expect(instance.getSimulation().defeatedPoiIds).toEqual([]);
  expect(state().world.regions['0-0']?.camp).toEqual({ type: 'idle' });
});

it('keeps fractional contact times and the RNG sequence across local pauses until the next slot', () => {
  const initial = state();
  const run = (withPauses: boolean) => {
    useGameState.setState(initial, true);
    state().world.actions.startNewGame();
    const start = state().world.currentTime;
    const instance = remoteCamp();
    instance.makeCamp();
    instance.sleep();
    for (let minute = 1; minute <= 240; minute++) {
      instance.advance(1 / 60);
      if (withPauses && minute % 5 === 0) {
        instance.pause();
        instance.togglePause();
      }
      if (minute === 83) expect(instance.getSimulation().currentTime).toBe(start + 83 * 60_000);
    }
    return { snapshot: instance.getSimulation(), next: gameRng() };
  };
  expect(run(true)).toEqual(run(false));
});

it('applies a midnight stamina effect during travel without charging the route', () => {
  QUEST_DEFINITIONS.midnightRest = {
    name: 'Midnight rest',
    description: 'Recover at midnight.',
    stages: {
      initialStage: {
        timeLimit: {
          days: 1,
          showInJournal: false,
          onExpire: [{ type: 'modifyPartyStamina', delta: 10 }],
        },
      },
    },
  };
  try {
    state().world.actions.startNewGame();
    state().characters.actions.resetStaminaToMax('protagonist');
    const midnight = new Date('2069-05-11T00:00:00').getTime();
    useGameState.setState(
      produce(state(), (draft) => {
        draft.world.currentTime = midnight - 60_000;
        draft.characters.byId.protagonist.stamina -= 5;
      }),
    );
    const instance = controller();
    const maximum = instance.getSimulation().members[0].maxStamina;
    instance.moveToPoint({ x: 1500, y: 1400 });
    instance.advance(0.36);
    expect(instance.getSimulation().members[0].stamina).toBe(maximum - 5);
    instance.advance(0.04);
    expect(state().world.currentTime).toBe(midnight);
    expect(state().characters.byId.protagonist.stamina).toBe(maximum);
    expect(instance.getSimulation().members[0].stamina).toBe(maximum);
  } finally {
    delete QUEST_DEFINITIONS.midnightRest;
  }
});

it('keeps frames out of the main store and commits movement, time and inventory navigation once', () => {
  const instance = controller();
  const before = state().world.currentTime;
  const changes = vi.fn();
  const unsubscribe = useGameState.subscribe(changes);
  instance.moveToPoint({ x: 1400, y: 1300 });
  for (let i = 0; i < 120; i++) instance.advance(1 / 60);
  expect(changes).not.toHaveBeenCalled();
  expect(state().world.currentTime).toBe(before);
  instance.navigate('characterDetails');
  unsubscribe();
  expect(changes).toHaveBeenCalledTimes(1);
  expect(state().world.currentTime).toBe(before + 5 * 60_000);
  expect(state().ui.currentScreen).toBe('characterDetails');
  expect(state().ui.characterDetailsReturnScreen).toBe('regionMap');
  expect(state().world.regions['0-0']?.partyPosition).toEqual(
    instance.getSimulation().partyPosition,
  );
  const target = instance.hud.getState().target;
  state().ui.closeCharacterDetails();
  const reopened = controller();
  expect(reopened.hud.getState()).toMatchObject({ paused: true, target });
  expect(reopened.getSimulation().partyPosition).toEqual(instance.getSimulation().partyPosition);
});

it.each(['on the way', 'at contact'])(
  'pauses when the selected POI expires %s at midnight',
  (when) => {
    const midnight = new Date('2069-05-11T00:00:00').getTime();
    useGameState.setState(
      produce(state(), (draft) => {
        draft.world.currentTime = midnight - 1000;
        const hub = draft.poiSlice.pois.fixtureHub as NonCellPoiNode;
        hub.details.lifetimeDaysLeft = 1;
      }),
    );
    const sim = createRegionSimulation(state());
    if (when === 'at contact') {
      const { x, y } = sim.pois.fixtureHub.position;
      sim.partyPosition = { x: x - REGION_POI_CONTACT_DISTANCE - PLAYER_REGION_SPEED / 60, y };
    }
    const instance = new RegionController(sim, synchronizeRegion);
    instance.moveToPoi('fixtureHub');
    instance.advance(0.2);
    expect(instance.hud.getState()).toMatchObject({
      paused: true,
      targetLost: true,
      target: null,
      arrivedPoiId: null,
    });
    expect(state().world.currentTime).toBe(midnight);
    expect(instance.getSimulation().currentTime).toBe(midnight);
    expect(state().poiSlice.pois.fixtureHub).toBeUndefined();
    expect(instance.getSimulation().pois.fixtureHub).toBeUndefined();
    expect(state().world.regions['0-0']?.movementTarget).toBeNull();
  },
);
