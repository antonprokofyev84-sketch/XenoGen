import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GROUP_ARCHETYPE_PROFILES } from '@/data/initial/groupArchetypes';
import { GAME_MINUTES_PER_REAL_SECOND } from '@/data/region.rules';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { resolveInteractionNavigation } from '@/systems/interaction/resolveOptions';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { testRegionSimulation } from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { resolveRegionPoiName } from '@/systems/world/locationPresentation';
import { canEnterPoi, resolvePoiEntryBlock } from '@/systems/world/poiEntry';
import { markFixturePoiForRemoval, startRegionGame } from '@/systems/world/testRegionEntry';
import type { RegionSimulation } from '@/types/region.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';

import { RegionController } from './RegionController';
import { synchronizeRegion } from './regionWorld';
import { placeStationaryGuards } from './testRegionGuards';

const state = () => useGameState.getState();
const update = (operation: (draft: StoreState) => void) =>
  useGameState.setState(produce(state(), operation));
const controller = () => new RegionController(createRegionSimulation(state()), synchronizeRegion);
const cache = () => state().poiSlice.pois.fixtureRegionCache as NonCellPoiNode;
const workshop = () => state().poiSlice.pois.fixtureRegionWorkshop as NonCellPoiNode;
const placeCacheUnderParty = (difficulty = 0) =>
  update((draft) => {
    const site = draft.poiSlice.pois.fixtureRegionCache as NonCellPoiNode;
    // Bootstrap создал карту и её позицию до подготовки fixture.
    site.regionPosition = { ...draft.party.regionPosition };
    site.details.discoveryDifficulty = difficulty;
  });
const read = () => {
  while (state().interactionSlice.currentInteraction?.currentEntry)
    state().interactionSlice.actions.continueInteraction();
};

beforeEach(() => {
  startRegionGame();
});

afterEach(() => {
  vi.restoreAllMocks();
  configureGameRng({ mode: 'random' });
});

describe('Active regional scouting', () => {
  it.each([15, 100])(
    'adds the PER and INT base to purchased scouting once, regardless of WILL (%i)',
    (will) => {
      const { actions, protagonistId } = state().characters;
      actions.resetProtagonist();
      actions.setMainStat(protagonistId, 'per', 44);
      actions.setMainStat(protagonistId, 'int', 29);
      actions.setMainStat(protagonistId, 'will', will);
      actions.changeSkill(protagonistId, 'scouting', 25);
      actions.finalizeCharacterCreation(protagonistId);
      // Округляется сумма 8,8 + 2,9. К базе 11 прибавляются 25 купленных очков.
      expect(controller().getSimulation().scout).toEqual({ perception: 44, scouting: 36 });
      actions.changeMainStat(protagonistId, 'per', 20);
      expect(controller().getSimulation().scout).toEqual({ perception: 64, scouting: 36 });
    },
  );

  it('uses the protagonist’s scouting for identification even at zero distance', () => {
    placeCacheUnderParty(25);
    for (const [skill, expected] of [
      [9, 'hidden'],
      [20, 'unknown'],
      [25, 'revealed'],
    ] as const) {
      state().characters.actions.setSkill(state().characters.protagonistId, 'scouting', skill);
      const instance = controller();
      expect(instance.hud.getState().scoutRadius).toBe(175);
      instance.setSpeed(1);
      instance.advance(5 / GAME_MINUTES_PER_REAL_SECOND);
      expect(instance.getSimulation().pois.fixtureRegionCache.discoveryState).toBe(expected);
    }
  });

  it('updates the HUD and reach from the protagonist’s effective perception on return', () => {
    const hero = state().characters.protagonistId;
    update((draft) => {
      const site = draft.poiSlice.pois.fixtureRegionCache as NonCellPoiNode;
      const { x, y } = draft.party.regionPosition;
      site.regionPosition = { x: x + 190, y };
      site.details.discoveryDifficulty = 0;
    });
    const first = controller();
    expect(first.getSimulation().scout).toEqual({ perception: 30, scouting: 9 });
    expect(first.hud.getState().scoutRadius).toBe(175);
    first.setSpeed(1);
    first.advance(5 / GAME_MINUTES_PER_REAL_SECOND);
    expect(first.getSimulation().pois.fixtureRegionCache.discoveryState).toBe('hidden');

    first.navigate('characterDetails');
    state().characters.actions.setMainStat(hero, 'per', 55);
    state().traits.actions.addTraitToCharacter(hero, 'buzzed');
    state().ui.closeCharacterDetails();
    const next = controller();
    expect(next.getSimulation().scout).toEqual({ perception: 50, scouting: 9 });
    expect(next.hud.getState().scoutRadius).toBe(205);
    expect(next.getSimulation().pois.fixtureRegionCache.discoveryState).toBe('hidden');
    next.setSpeed(1);
    next.advance(5 / GAME_MINUTES_PER_REAL_SECOND);
    expect(next.getSimulation().pois.fixtureRegionCache.discoveryState).toBe('revealed');
  });

  it('keeps a valid radius when stacked penalties exhaust perception', () => {
    const hero = state().characters.protagonistId;
    state().characters.actions.setMainStat(hero, 'per', 15);
    state().traits.actions.addTraitToCharacter(hero, 'injury', { level: 2 });
    state().traits.actions.addTraitToCharacter(hero, 'buzzed');
    const instance = controller();
    expect(instance.getSimulation().scout).toEqual({ perception: 0, scouting: 9 });
    expect(instance.hud.getState().scoutRadius).toBe(130);
  });

  it('reads the two NPC stats independently from the archetype', ({ onTestFinished }) => {
    const archetype = GROUP_ARCHETYPE_PROFILES.fixtureAggressive;
    const previous = archetype.perception;
    onTestFinished(() => {
      archetype.perception = previous;
    });
    archetype.perception = { min: 30, max: 30 };
    const { pois } = createRegionSimulation(state());
    expect(pois.fixtureAggressiveGroup.group?.scout).toEqual({ perception: 30, scouting: 70 });
  });

  it('reveals a site on the next five-minute mark without writing the world', () => {
    placeCacheUnderParty();
    const instance = controller();
    const changes = vi.fn();
    const unsubscribe = useGameState.subscribe(changes);
    instance.advance(100);
    expect(instance.getSimulation().currentTime).toBe(state().world.currentTime);
    instance.setSpeed(1);
    instance.advance(4.9 / GAME_MINUTES_PER_REAL_SECOND);
    expect(instance.hud.getState().medallions).not.toContainEqual(
      expect.objectContaining({ id: 'fixtureRegionCache' }),
    );
    instance.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
    unsubscribe();
    expect(changes).not.toHaveBeenCalled();
    expect(cache().details.discoveryState).toBe('hidden');
    expect(instance.hud.getState().medallions).toContainEqual({
      id: 'fixtureRegionCache',
      templateId: 'fixtureRegionCache',
      discoveryState: 'revealed',
    });
    expect(instance.hud.getState().paused).toBe(false);
    expect(instance.getSimulation().currentTime).toBe(state().world.currentTime + 5 * 60_000);
    expect((state().poiSlice.pois.fixtureHiddenSite as NonCellPoiNode).details.discoveryState).toBe(
      'hidden',
    );
    expect(instance.getSimulation().pois).not.toHaveProperty('fixtureHiddenSite');
  });

  it('keeps the same world clock through inventory and overview without rolling on open', () => {
    placeCacheUnderParty();
    const first = controller();
    first.setSpeed(1);
    first.advance(2 / GAME_MINUTES_PER_REAL_SECOND);
    first.navigate('characterDetails');
    expect(cache().details.discoveryState).toBe('hidden');
    state().ui.closeCharacterDetails();
    const second = controller();
    second.advance(100);
    expect(cache().details.discoveryState).toBe('hidden');
    expect(second.getSimulation().currentTime).toBe(state().world.currentTime);
    second.navigate('strategicMap');
    state().ui.closeStrategicMap();
    const third = controller();
    third.togglePause();
    third.advance(3 / GAME_MINUTES_PER_REAL_SECOND);
    expect(third.getSimulation().pois.fixtureRegionCache.discoveryState).toBe('revealed');
    third.navigate('strategicMap');
    expect(cache().details.discoveryState).toBe('revealed');
  });

  it.each([
    { visit: 12, wait: 1 },
    { visit: 3 * 24 * 60 + 13, wait: 5 },
  ])(
    'skips all scouting during a $visit minute visit and waits $wait minutes after returning',
    ({ visit, wait }) => {
      update((draft) => {
        // Bootstrap создал снимок; позиция в контакте с известной таверной исключает новый путь.
        draft.party.regionPosition = { x: 1120, y: 1100 };
      });
      placeCacheUnderParty();
      const instance = controller();
      instance.setSpeed(1);
      instance.advance(2 / GAME_MINUTES_PER_REAL_SECOND);
      instance.pause();
      instance.moveToPoi('fixtureHub');
      instance.confirmEntry();
      state().world.actions.changeTime(visit);
      read();
      state().world.actions.travelToPoi('0-0');
      const reopened = controller();
      expect(cache().details.discoveryState).toBe('hidden');
      reopened.togglePause();
      reopened.advance((wait - 0.1) / GAME_MINUTES_PER_REAL_SECOND);
      expect(reopened.getSimulation().pois.fixtureRegionCache.discoveryState).toBe('hidden');
      reopened.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
      expect(reopened.getSimulation().pois.fixtureRegionCache.discoveryState).toBe('revealed');
    },
  );

  it('does not reveal a hidden site or an unknown POI merely by passing through its contact radius', () => {
    const start = { ...state().party.regionPosition };
    update((draft) => {
      const hidden = draft.poiSlice.pois.fixtureRegionCache as NonCellPoiNode;
      hidden.regionPosition = { x: start.x + 35, y: start.y };
      hidden.details.discoveryDifficulty = 0;
      const unknown = draft.poiSlice.pois.fixtureRegionWorkshop as NonCellPoiNode;
      unknown.regionPosition = { x: start.x + 30, y: start.y };
    });
    const instance = controller();
    instance.moveToPoint({ x: start.x + 65, y: start.y });
    instance.advance(10);
    expect(instance.getSimulation().pois.fixtureRegionCache.discoveryState).toBe('hidden');
    expect(instance.getSimulation().pois.fixtureRegionWorkshop.discoveryState).toBe('unknown');
    expect(instance.hud.getState()).toMatchObject({ paused: true, arrivedPoiId: null });
    instance.togglePause();
    instance.advance(2 / GAME_MINUTES_PER_REAL_SECOND);
    expect(instance.getSimulation().pois.fixtureRegionCache.discoveryState).toBe('revealed');
    expect(instance.getSimulation().pois.fixtureRegionWorkshop.discoveryState).toBe('unknown');
  });

  it('reveals a selected unknown POI on contact before checking its closed schedule', () => {
    const start = { ...state().party.regionPosition };
    update((draft) => {
      placeStationaryGuards(draft);
      const site = draft.poiSlice.pois.fixtureRegionWorkshop as NonCellPoiNode;
      site.regionPosition = { x: start.x + 70, y: start.y };
      // Template мастерской задаёт полное расписание.
      site.schedule!.morning = 'closed';
      // Этот сценарий проверяет отсутствие броска контакта, а не выбор цели караваном.
      // Bootstrap создал память этой мобильной группы.
      (draft.poiSlice.pois.fixtureCaravan as NonCellPoiNode).group!.longTermGoal = {
        type: 'wander',
        waypoint: { x: 0, y: 0 },
      };
      // Bootstrap создал память этой мобильной группы.
      (draft.poiSlice.pois.fixturePatrol as NonCellPoiNode).group!.longTermGoal = {
        type: 'wander',
        waypoint: {
          x: 1600,
          y: 1600,
        },
      };
    });
    configureGameRng({ mode: 'seeded', seed: 99 });
    const expectedNextRoll = createSeededRng(99)();
    const time = state().world.currentTime;
    const instance = controller();
    instance.moveToPoi('fixtureRegionWorkshop');
    instance.advance(3 / GAME_MINUTES_PER_REAL_SECOND);
    expect(instance.getSimulation().pois.fixtureRegionWorkshop.discoveryState).toBe('revealed');
    expect(resolvePoiEntryBlock(state(), 'fixtureRegionWorkshop')).toBe('closed');
    expect(instance.hud.getState().entryBlock).toBe('closed');
    expect(instance.hud.getState()).toMatchObject({
      paused: true,
      arrivedPoiId: 'fixtureRegionWorkshop',
    });
    instance.confirmEntry();
    instance.declineEntry();
    expect(state().party.currentPartyPosition).toBe('0-0');
    expect(instance.getSimulation().pois.fixtureRegionWorkshop.discoveryState).toBe('revealed');
    expect(instance.hud.getState().medallions).toContainEqual({
      id: 'fixtureRegionWorkshop',
      templateId: 'fixtureRegionWorkshop',
      discoveryState: 'revealed',
    });
    expect(
      resolveRegionPoiName(
        workshop().templateId,
        instance.getSimulation().pois.fixtureRegionWorkshop.discoveryState,
      ),
    ).toBe('Sealed workshop');
    expect(state().world.currentTime).toBe(time);
    expect(instance.getSimulation().currentTime).toBeGreaterThan(time);
    expect(gameRng()).toBe(expectedNextRoll);
  });

  it('reveals a nearby unknown POI immediately on pause without advancing the clock', () => {
    update((draft) => {
      const site = draft.poiSlice.pois.fixtureRegionWorkshop as NonCellPoiNode;
      // Bootstrap создал текущую позицию региона.
      site.regionPosition = { ...draft.party.regionPosition };
    });
    const time = state().world.currentTime;
    const instance = controller();
    expect(canEnterPoi(state(), 'fixtureRegionWorkshop')).toBe(false);
    expect(resolveRegionPoiName(workshop().templateId, workshop().details.discoveryState)).toBe(
      'Unidentified location',
    );
    instance.moveToPoi('fixtureRegionWorkshop');
    expect(instance.getSimulation().pois.fixtureRegionWorkshop.discoveryState).toBe('revealed');
    expect(state().world.currentTime).toBe(time);
    instance.declineEntry();
    expect(instance.getSimulation().pois.fixtureRegionWorkshop.discoveryState).toBe('revealed');
  });

  it('keeps internal navigation restricted to revealed rooms after replacing the boolean field', () => {
    const instance = controller();
    instance.moveToPoi('fixtureHub');
    instance.advance(100);
    instance.confirmEntry();
    read();
    update((draft) => {
      (draft.poiSlice.pois.fixtureOpenSite as NonCellPoiNode).details.discoveryState = 'unknown';
    });
    expect(
      resolveInteractionNavigation(state()).poiTransitions.map((option) => option.poiId),
    ).not.toContain('fixtureOpenSite');
    expect(
      resolveInteractionNavigation(state()).poiTransitions.map((option) => option.poiId),
    ).not.toContain('fixtureHiddenSite');
    expect(canEnterPoi(state(), 'fixtureOpenSite')).toBe(false);
    expect(canEnterPoi(state(), 'fixtureHiddenSite')).toBe(false);
  });

  it('runs scouting during camp and preserves discovered POIs after resting', () => {
    markFixturePoiForRemoval('fixtureAggressiveGroup');
    markFixturePoiForRemoval('fixturePatrol');
    placeCacheUnderParty();
    const instance = controller();
    instance.makeCamp();
    instance.rest(60);
    instance.advance(1);
    expect(instance.getSimulation().pois.fixtureRegionCache.discoveryState).toBe('revealed');
    expect(instance.hud.getState()).toMatchObject({ paused: true, camp: { type: 'idle' } });
    expect(instance.getSimulation().currentTime).toBe(state().world.currentTime + 60 * 60_000);
    instance.packCamp();
    instance.navigate('characterDetails');
    state().ui.closeCharacterDetails();
    expect(controller().getSimulation().pois.fixtureRegionCache.discoveryState).toBe('revealed');
  });

  it('commits scouting exactly at the slot boundary when starting at 07:58', () => {
    placeCacheUnderParty();
    update((draft) => {
      draft.world.currentTime = new Date('2069-05-10T07:58:00').getTime();
    });
    const observed: number[] = [];
    const unsubscribe = useGameState.subscribe((next) => observed.push(next.world.currentTime));
    const instance = controller();
    instance.setSpeed(1);
    instance.advance(5 / GAME_MINUTES_PER_REAL_SECOND);
    unsubscribe();
    expect(observed).toEqual([new Date('2069-05-10T08:00:00').getTime()]);
    expect(instance.getSimulation().currentTime).toBe(new Date('2069-05-10T08:03:00').getTime());
    expect(instance.getSimulation().pois.fixtureRegionCache.discoveryState).toBe('revealed');
    expect(cache().details.discoveryState).toBe('revealed');
  });

  it('does not resurrect a POI when discovery and its expiry share midnight', () => {
    placeCacheUnderParty();
    update((draft) => {
      draft.world.currentTime = new Date('2069-05-10T23:55:00').getTime();
      (draft.poiSlice.pois.fixtureRegionCache as NonCellPoiNode).details.lifetimeDaysLeft = 1;
    });
    const instance = controller();
    instance.setSpeed(1);
    instance.advance(5 / GAME_MINUTES_PER_REAL_SECOND);
    expect(state().world.currentTime).toBe(new Date('2069-05-11T00:00:00').getTime());
    expect(state().poiSlice.pois.fixtureRegionCache).toBeUndefined();
    expect(instance.getSimulation().pois).not.toHaveProperty('fixtureRegionCache');
    instance.pause();
    expect(state().poiSlice.pois.fixtureRegionCache).toBeUndefined();
  });
});

describe('Seeded scouting across frame rates', () => {
  function run(fps: number): Readonly<RegionSimulation> {
    configureGameRng({ mode: 'seeded', seed: 72 });
    const snapshot: RegionSimulation = testRegionSimulation({
      currentTime: new Date('2069-05-10T08:00:00').getTime(),
      pois: {
        near: {
          templateId: 'fixtureHub',
          lifetimeDaysLeft: null,
          position: { x: 300, y: 100 },
          discoveryState: 'hidden',
          discoveryDifficulty: 25,
        },
        far: {
          templateId: 'fixtureHub',
          lifetimeDaysLeft: null,
          position: { x: 650, y: 100 },
          discoveryState: 'unknown',
          discoveryDifficulty: 40,
        },
      },
    });
    const instance = new RegionController(snapshot, (value) => ({
      simulation: structuredClone(value),
    }));
    instance.moveToPoint({ x: 1000, y: 100 });
    for (let frame = 0; frame < 10 * fps; frame++) instance.advance(1 / fps);
    return instance.getSimulation();
  }

  it.each([30, 60, 120, 144])(
    'matches the same fixed-step trajectory and rolls at %i FPS',
    (fps) => {
      // 0.1 FPS подаёт один десятисекундный кадр; игровой шаг остаётся прежним.
      expect(run(fps)).toEqual(run(0.1));
    },
  );
});
