import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GAME_MINUTES_PER_REAL_SECOND, PLAYER_REGION_SPEED } from '@/data/region.rules';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { MIN_STAMINA, nextSleepEnd, restingStaminaRecovery } from '@/systems/characters/stamina';
import { EMPTY_RESOLVED_COST, resolveCostShortages } from '@/systems/interaction/actionCosts';
import { regionDistance } from '@/systems/region/movement';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { configureGameRng } from '@/systems/rolls/rng';
import { canEnterPoi } from '@/systems/world/poiEntry';
import {
  markFixturePoiForRemoval,
  setFixtureRegionTime,
  startRegionGame,
} from '@/systems/world/testRegionEntry';
import type { NonCellPoiNode } from '@/types/worldNode.types';

import { RegionController } from './RegionController';
import { synchronizeRegion } from './regionWorld';

const state = () => useGameState.getState();
const update = (operation: (draft: StoreState) => void) =>
  useGameState.setState(produce(state(), operation));
const controller = () => new RegionController(createRegionSimulation(state()), synchronizeRegion);
const stamina = () => state().characters.byId.protagonist.stamina;
function read() {
  while (state().interactionSlice.currentInteraction?.currentEntry)
    state().interactionSlice.actions.continueInteraction();
}
const setTime = (time: string) => setFixtureRegionTime(new Date(time).getTime());

beforeEach(() => {
  startRegionGame();
  // Проверки восстановления используют мирный регион; перехват лагеря проверяется отдельно.
  markFixturePoiForRemoval('fixtureAggressiveGroup');
  markFixturePoiForRemoval('fixturePatrol');
  for (const faction of ['scavengers', 'traders', 'independents'])
    state().factions.actions.changeReputation(faction, 100);
  update((draft) => {
    draft.characters.byId.protagonist.stamina = 20;
  });
});

afterEach(() => configureGameRng({ mode: 'random' }));

describe('Personal stamina on a regional journey', () => {
  it('preserves stamina across travel, pauses, reopening and waiting', () => {
    const initial = state();
    const continuous = controller();
    continuous.moveToPoint({ x: 1500, y: 1400 });
    continuous.advance(6);
    continuous.pause();
    const expected = continuous.getSimulation().members[0].stamina;
    expect(state()).toBe(initial);
    const position = continuous.getSimulation().partyPosition;
    expect(expected).toBe(20);

    useGameState.setState(initial, true);
    const first = controller();
    first.moveToPoint({ x: 1500, y: 1400 });
    first.advance(3);
    first.navigate('characterDetails');
    state().ui.closeCharacterDetails();
    const second = controller();
    second.togglePause();
    second.advance(3);
    second.pause();
    expect(second.getSimulation().members[0].stamina).toBeCloseTo(expected);
    expect(second.getSimulation().partyPosition.x).toBeCloseTo(position.x);
    expect(second.getSimulation().partyPosition.y).toBeCloseTo(position.y);
    second.moveToPoint(second.getSimulation().partyPosition);
    second.setSpeed(4);
    second.advance(10);
    second.pause();
    expect(second.getSimulation().members[0].stamina).toBeCloseTo(expected);
  });

  it('charges only the POI transitions to the active party and leaves the reserve unchanged', () => {
    const companion = structuredClone(state().characters.byId.protagonist);
    update((draft) => {
      draft.characters.byId.companion = { ...companion, id: 'companion', name: 'Companion' };
      draft.characters.byId.reserve = { ...companion, id: 'reserve', name: 'Reserve' };
      draft.party.reserveIds = ['reserve'];
    });
    const outward = controller();
    outward.moveToPoi('fixtureHub');
    outward.advance(100);
    outward.confirmEntry();
    read();
    const heroAfterOutward = stamina();
    expect(heroAfterOutward).toBe(20);
    state().party.actions.addMember('companion');
    state().world.actions.travelToPoi('fixtureOpenSite');
    read();
    state().world.actions.travelToPoi('fixtureHub');
    read();
    state().world.actions.travelToPoi('0-0');
    const returning = controller();
    returning.moveToPoint({ x: 100, y: 100 });
    returning.advance(6);
    returning.pause();
    expect(returning.getSimulation().members[1].stamina).toBe(18);
    returning.navigate('characterDetails');
    expect(stamina()).toBeCloseTo(heroAfterOutward - 2);
    expect(state().characters.byId.companion.stamina).toBe(18);
    expect(state().characters.byId.reserve.stamina).toBe(20);
  });

  it('allows movement at the negative stamina limit', () => {
    update((draft) => {
      draft.characters.byId.protagonist.stamina = MIN_STAMINA;
    });
    const instance = controller();
    const start = { ...instance.getSimulation().partyPosition };
    instance.moveToPoint({ x: 1500, y: 1400 });
    instance.advance(1);
    instance.pause();
    expect(instance.getSimulation().members[0].stamina).toBe(MIN_STAMINA);
    expect(regionDistance(start, instance.getSimulation().partyPosition)).toBeCloseTo(
      PLAYER_REGION_SPEED * GAME_MINUTES_PER_REAL_SECOND,
    );
    expect(instance.hud.getState().stamina[0].value).toBe(MIN_STAMINA);
  });
});

describe('Camp rest and sleep', () => {
  it('ignores travel and repeated rest orders until the current rest is stopped', () => {
    const instance = controller();
    const start = instance.getSimulation().currentTime;
    instance.makeCamp();
    instance.rest(60, 0);
    instance.moveToPoi('fixtureHub', 50);
    instance.moveToPoint({ x: 200, y: 100 }, 100);
    instance.rest(180, 150);
    instance.sleep(200);
    expect(instance.hud.getState()).toMatchObject({
      camp: { type: 'rest', until: start + 60 * 60_000 },
      target: null,
    });
    instance.stopRest(250);
    expect(instance.getSimulation().members[0].stamina).toBeCloseTo(22.5);
  });

  it('removes the fatigue warning before the displayed SP change from zero', () => {
    update((draft) => {
      draft.characters.byId.protagonist.stamina = 0;
    });
    const instance = controller();
    instance.makeCamp();
    instance.rest(60);
    expect(instance.hud.getState().stamina[0]).toMatchObject({ value: 0, tired: true });
    instance.advance(0.002);
    expect(instance.hud.getState().stamina[0]).toMatchObject({ value: 0, tired: false });
  });

  it.each(['stopRest', 'packCamp'] as const)(
    'ignores a stale %s command after leaving camp',
    (command) => {
      const instance = controller();
      instance.makeCamp();
      instance.rest(60);
      instance.packCamp();
      const position = { x: 1500, y: 1400 };
      instance.moveToPoint(position);
      instance[command]();
      expect(instance.hud.getState()).toMatchObject({
        camp: null,
        paused: false,
        target: { type: 'point', position },
      });
    },
  );

  it.each([-8, -8.001])(
    'preserves the exact 2 SP payment threshold after resting from %s SP',
    (initial) => {
      update((draft) => {
        draft.characters.byId.protagonist.stamina = initial;
      });
      const instance = controller();
      instance.makeCamp();
      instance.rest(60);
      instance.advance(2);
      instance.navigate('characterDetails');
      const cost = { ...EMPTY_RESOLVED_COST, stamina: 2 };
      expect(stamina()).toBeCloseTo(initial + 10, 10);
      expect(resolveCostShortages(state(), cost)).toHaveLength(initial === -8 ? 0 : 1);
    },
  );

  it.each([false, true])(
    'pays the full 2 SP action after a fractional arrival and a slot change (open inventory: %s)',
    (inventory) => {
      setTime('2069-05-10T07:00:00');
      update((draft) => {
        draft.characters.byId.protagonist.stamina = -8;
      });
      state().inventory.actions.modifyMoney('protagonist', 100);
      let instance = controller();
      instance.moveToPoint({ x: 788, y: 832 });
      instance.advance(10);
      const start = instance.getSimulation().currentTime;
      expect(start).not.toBe(Math.round(start));
      instance.makeCamp();
      instance.rest(60, 0);
      instance.pause(250);
      if (inventory) {
        instance.navigate('characterDetails');
        state().ui.closeCharacterDetails();
        instance = controller();
      }
      instance.togglePause();
      instance.advance(1);
      expect(instance.getSimulation().currentTime).toBe(start + 60 * 60_000);
      expect(state().world.currentTime).toBe(new Date('2069-05-10T08:00:00').getTime());
      instance.packCamp();
      instance.moveToPoi('fixtureHub');
      instance.advance(100);
      instance.confirmEntry();
      read();
      state().interactionSlice.actions.startNpcConversation('keeper', 'fixtureKeeper');
      read();
      expect(stamina()).toBe(2);
      state().interactionSlice.actions.performAction('fixture:buyDrink');
      expect(stamina()).toBe(0);
    },
  );

  it('uses the old speed until the rest command, including a partial step', () => {
    const instance = controller();
    const start = instance.getSimulation().currentTime;
    instance.makeCamp(0);
    instance.setSpeed(1, 1000);
    instance.rest(60, 1020);
    instance.pause(1040);
    expect(instance.getSimulation().partyActivity).toEqual({
      type: 'rest',
      until: start + 60 * 60_000 + 3000,
    });
    expect(instance.getSimulation().currentTime).toBe(start + 75_000);
    expect(instance.getSimulation().members[0].stamina).toBeCloseTo(20.2);
  });

  it('calculates the morning from the date at the sleep command', () => {
    setTime('2069-05-10T23:59:58.500');
    const instance = controller();
    instance.makeCamp(0);
    instance.setSpeed(1, 1000);
    instance.sleep(1020);
    expect(instance.getSimulation().partyActivity).toEqual({
      type: 'sleep',
      until: new Date('2069-05-12T07:00:00').getTime(),
    });
  });

  it('stops the route and restores only the elapsed quarter hour when rest is interrupted', () => {
    const instance = controller();
    instance.moveToPoint({ x: 1500, y: 1400 });
    instance.advance(3);
    instance.makeCamp();
    const before = instance.getSimulation().members[0].stamina;
    const time = instance.getSimulation().currentTime;
    const position = { ...instance.getSimulation().partyPosition };
    expect(instance.hud.getState()).toMatchObject({
      camp: { type: 'idle' },
      target: null,
      paused: true,
    });
    instance.rest(60);
    instance.advance(0.25);
    instance.stopRest();
    expect(instance.getSimulation().currentTime).toBe(time + 15 * 60_000);
    expect(instance.getSimulation().members[0].stamina).toBeCloseTo(before + 2.5);
    expect(instance.getSimulation().partyPosition).toEqual(position);
    instance.advance(100);
    expect(instance.getSimulation().currentTime).toBe(time + 15 * 60_000);
    instance.packCamp();
    expect(instance.getSimulation().partyActivity).toBeNull();
    expect(stamina()).toBe(20);
  });

  it('finishes at the selected time and uses the same recovery as the world rest command', () => {
    const initial = state();
    const time = initial.world.currentTime;
    const instance = controller();
    instance.makeCamp();
    instance.rest(60);
    instance.advance(10);
    expect(state()).toBe(initial);
    expect(instance.getSimulation().currentTime).toBe(time + 60 * 60_000);
    expect(instance.hud.getState()).toMatchObject({ camp: { type: 'idle' }, paused: true });
    const rested = instance.getSimulation().members[0].stamina;
    expect(rested).toBeCloseTo(30);
    useGameState.setState(initial, true);
    state().world.actions.restForMinutes(60);
    expect(stamina()).toBeCloseTo(rested);
    expect(state().world.currentTime).toBe(time + 60 * 60_000);
  });

  it('preserves a paused rest through inventory and completes without paying recovery twice', () => {
    const time = state().world.currentTime;
    const instance = controller();
    instance.makeCamp();
    instance.rest(60);
    instance.advance(0.25);
    instance.navigate('characterDetails');
    expect(stamina()).toBeCloseTo(22.5);
    state().ui.closeCharacterDetails();
    const reopened = controller();
    expect(reopened.hud.getState()).toMatchObject({
      paused: true,
      camp: { type: 'rest', until: time + 60 * 60_000 },
    });
    reopened.togglePause();
    reopened.advance(5);
    expect(stamina()).toBeCloseTo(22.5);
    expect(reopened.getSimulation().members[0].stamina).toBeCloseTo(30);
    reopened.navigate('strategicMap');
    expect(stamina()).toBeCloseTo(30);
    expect(state().world.currentTime).toBe(time + 60 * 60_000);
  });

  it('runs one day tick when rest completion and midnight coincide', () => {
    setTime('2069-05-10T23:00:00');
    const instance = controller();
    instance.makeCamp();
    const changes = vi.fn<(next: StoreState, previous: StoreState) => void>();
    const unsubscribe = useGameState.subscribe(changes);
    instance.rest(60);
    instance.advance(2);
    unsubscribe();
    expect(changes).toHaveBeenCalledTimes(1);
    const dayTicks = changes.mock.calls.filter(([next, previous]) => {
      const nextPoi = next.poiSlice.pois.fixtureTempSite as NonCellPoiNode;
      const previousPoi = previous.poiSlice.pois.fixtureTempSite as NonCellPoiNode;
      return nextPoi.details.lifetimeDaysLeft !== previousPoi.details.lifetimeDaysLeft;
    });
    expect(dayTicks).toHaveLength(1);
    expect(state().world.currentTime).toBe(new Date('2069-05-11T00:00:00').getTime());
    expect(state().poiSlice.pois.fixtureTempSite.details).toMatchObject({ lifetimeDaysLeft: 1 });
    expect(stamina()).toBeCloseTo(30);
  });

  it('counts sleep from the world millisecond of a fractional start through midnight', () => {
    setTime('2069-05-10T23:59:00');
    update((draft) => {
      draft.characters.byId.protagonist.stamina = -90;
    });
    const instance = controller();
    instance.makeCamp();
    instance.setSpeed(1, 0);
    instance.sleep(1.005);
    const start = instance.getSimulation().currentTime;
    const until = nextSleepEnd(start);
    expect(start).not.toBe(Math.round(start));
    instance.advance(100);
    expect(instance.getSimulation().currentTime).toBe(until);
    expect(instance.getSimulation().members[0].stamina).toBeCloseTo(
      -90 + restingStaminaRecovery((until - Math.round(start)) / 60_000),
      9,
    );
  });

  it('sleeps through the day boundary until 07:00 and shares the world sleep end and recovery', () => {
    setTime('2069-05-10T23:59:00');
    update((draft) => {
      draft.characters.byId.protagonist.stamina = -90;
    });
    const initial = state();
    const until = nextSleepEnd(initial.world.currentTime);
    const instance = controller();
    instance.makeCamp();
    instance.sleep();
    instance.advance(100);
    expect(instance.getSimulation().currentTime).toBe(new Date('2069-05-11T07:00:00').getTime());
    expect(state().world.currentTime).toBe(new Date('2069-05-11T04:00:00').getTime());
    expect(state().poiSlice.pois.fixtureTempSite.details).toMatchObject({ lifetimeDaysLeft: 1 });
    expect(instance.hud.getState()).toMatchObject({ paused: true, camp: { type: 'idle' } });
    const recovered = instance.getSimulation().members[0].stamina;
    expect(recovered).toBeCloseTo(-90 + (7 * 60 + 1) / 6);
    useGameState.setState(initial, true);
    state().world.actions.restUntilMorning();
    expect(state().world.currentTime).toBe(until);
    expect(stamina()).toBeCloseTo(recovered);
  });

  it('uses the following day for sleep started before dawn and caps stamina at the personal maximum', () => {
    setTime('2069-05-10T06:00:00');
    const instance = controller();
    const maximum = instance.getSimulation().members[0].maxStamina;
    instance.makeCamp();
    instance.sleep();
    instance.advance(100);
    expect(instance.getSimulation().currentTime).toBe(new Date('2069-05-11T07:00:00').getTime());
    expect(instance.getSimulation().members[0].stamina).toBe(maximum);
  });

  it('refreshes the opening schedule during camp and allows entry after resting', () => {
    setTime('2069-05-10T07:00:00');
    update((draft) => {
      const hub = draft.poiSlice.pois.fixtureHub as NonCellPoiNode;
      // Начальное полное расписание hub позволяет менять конкретный слот.
      hub.schedule!.early_morning = 'closed';
    });
    const instance = controller();
    expect(canEnterPoi(state(), 'fixtureHub')).toBe(false);
    instance.makeCamp();
    instance.rest(60);
    instance.advance(2);
    instance.packCamp();
    expect(canEnterPoi(state(), 'fixtureHub')).toBe(true);
    instance.moveToPoi('fixtureHub');
    instance.advance(100);
    instance.confirmEntry();
    expect(state().party.currentPartyPosition).toBe('fixtureHub');
  });
});
