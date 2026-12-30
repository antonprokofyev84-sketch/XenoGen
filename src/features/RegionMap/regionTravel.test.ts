import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE } from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { synchronizeRegion } from '@/features/RegionMap/regionWorld';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { createRegionActors } from '@/systems/region/actors';
import { groupWalkSpeed } from '@/systems/region/groupCharacteristics';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { stepRegion } from '@/systems/region/stepRegion';
import { configureGameRng } from '@/systems/rolls/rng';
import type { NonCellPoiNode } from '@/types/worldNode.types';

const state = () => useGameState.getState();
const update = (change: (draft: StoreState) => void) =>
  useGameState.setState(produce(state(), change));
const read = () => {
  while (state().interactionSlice.currentInteraction?.currentEntry)
    state().interactionSlice.actions.continueInteraction();
};
beforeEach(() => {
  configureGameRng({ mode: 'seeded', seed: 19 });
  useGameState.setState(useGameState.getInitialState(), true);
  state().characters.actions.resetProtagonist();
  state().world.actions.startNewGame();
});
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Regional travel state and transactions', () => {
  it('initializes each mobile group at full stamina with a positive walking speed', () => {
    const sim = createRegionSimulation(state());
    for (const poi of Object.values(sim.pois))
      if (poi.group) expect(poi.group.stamina).toBe(poi.group.maxStamina);
    // Все три мобильных POI созданы при запуске новой игры.
    const speed = (id: string) => groupWalkSpeed(sim.pois[id].group!);
    expect(sim.pois.fixtureStealthGroup.group?.longTermGoal).toEqual({ type: 'stationary' });
    expect(speed('fixtureStealthGroup')).toBe(24);
    expect(speed('fixtureAggressiveGroup')).toBe(31);
    expect(speed('fixturePatrol')).toBe(31.5);
  });
  it('counts active members and captives for speed and excludes the reserve', () => {
    update((draft) => {
      draft.characters.byId.active = {
        ...draft.characters.byId.protagonist,
        id: 'active',
        name: 'Active',
        stamina: 10,
      };
      draft.characters.byId.reserve = {
        ...draft.characters.byId.protagonist,
        id: 'reserve',
        name: 'Reserve',
        stamina: -20,
      };
      draft.party.activeIds.push('active');
      draft.party.reserveIds.push('reserve');
      draft.party.captives.push({
        id: 'captive',
        templateId: 'youngScavenger',
        level: 1,
        faction: 'scavengers',
        appearanceVariation: 0,
        rarity: 'common',
      });
    });
    const sim = createRegionSimulation(state());
    expect(sim.partyBaseSpeed).toBe(41 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE);
    expect(sim.members.map((member) => member.id)).toEqual(['protagonist', 'active']);
    const controller = new RegionController(sim, synchronizeRegion);
    controller.moveToPoint({ x: 1100, y: 832 });
    controller.advance(1);
    controller.pause();
    expect(state().characters.byId.active.stamina).toBe(10);
    expect(controller.getSimulation().members[1].stamina).toBe(10);
    expect(state().characters.byId.reserve.stamina).toBe(-20);
  });
  it('commits fractional NPC stamina once and preserves it over pause and inventory navigation', () => {
    const sim = createRegionSimulation(state());
    // fixturePatrol — мобильный экземпляр с запасом и патрульным занятием из bootstrap.
    const group = sim.pois.fixturePatrol.group!;
    group.stamina = group.maxStamina - 1;
    stepRegion(sim, 0.25);
    const stamina = group.stamina;
    expect(stamina).toBeCloseTo(group.maxStamina - 0.875);
    state().world.actions.synchronizeRegion(sim);
    expect((state().poiSlice.pois.fixturePatrol as NonCellPoiNode).group?.stamina).toBe(stamina);
    const controller = new RegionController(createRegionSimulation(state()), synchronizeRegion);
    controller.pause();
    controller.navigate('characterDetails');
    expect(createRegionSimulation(state()).pois.fixturePatrol.group?.stamina).toBe(stamina);
    expect((state().poiSlice.pois.fixturePatrol as NonCellPoiNode).group?.stamina).toBe(stamina);
  });
  it('preserves travel mode across a POI visit and restores the held group without charging the party', () => {
    update((draft) => {
      // Bootstrap creates a group for the mobile caravan.
      (draft.poiSlice.pois.fixtureCaravan as NonCellPoiNode).group!.stamina = 0;
    });
    const sim = createRegionSimulation(state());
    sim.partyPosition = { ...sim.pois.fixtureCaravan.position };
    sim.pois.fixtureCaravan.discoveryState = 'revealed';
    const controller = new RegionController(sim, synchronizeRegion);
    controller.setTravelMode('stealth');
    controller.moveToPoi('fixtureCaravan');
    controller.confirmEntry();
    expect(state().party.currentPartyPosition).toBe('fixtureCaravan');
    read();
    const stamina = state().characters.byId.protagonist.stamina;
    state().world.actions.changeTime(60);
    state().interactionSlice.actions.performAction('fixture:groupQuietLeave');
    read();
    expect(state().party.currentPartyPosition).toBe('0-0');
    const reopened = createRegionSimulation(state());
    expect(reopened.travelMode).toBe('stealth');
    expect(reopened.pois.fixtureCaravan.group?.stamina).toBeCloseTo(60);
    expect(state().characters.byId.protagonist.stamina).toBe(stamina);
  });
  it('switches stealth at zero stamina without resetting the route or clock', () => {
    update((draft) => {
      draft.characters.byId.protagonist.stamina = 0;
    });
    const sim = createRegionSimulation(state());
    const controller = new RegionController(sim, synchronizeRegion);
    controller.moveToPoint({ x: 1000, y: 832 });
    controller.advance(0.4);
    const target = sim.partyActivity;
    controller.setTravelMode('stealth');
    expect(controller.hud.getState()).toMatchObject({ travelMode: 'stealth', target });
    expect(sim.currentTime).toBe(state().world.currentTime + 60_000);
    expect(createRegionActors({}, sim).$player.discoveryDifficulty).toBe(37.5);
    controller.advance(0.4);
    expect(sim.currentTime).toBe(state().world.currentTime + 120_000);
    controller.setTravelMode('normal');
    expect(createRegionActors({}, sim).$player.discoveryDifficulty).toBe(25);
    controller.setTravelMode('stealth');
    controller.navigate('characterDetails');
    expect(state().characters.byId.protagonist.stamina).toBe(0);
    expect(createRegionSimulation(state()).travelMode).toBe('stealth');
    state().world.actions.startNewGame();
    expect(createRegionSimulation(state()).travelMode).toBe('normal');
  });
  it.each([
    { mode: 'normal' as const, minutes: 62.43 },
    { mode: 'stealth' as const, minutes: 96.05 },
  ])('times a direct trip from the base to Harbor Town in $mode', ({ mode, minutes }) => {
    const sim = createRegionSimulation(state());
    sim.partyPosition = { ...sim.pois.fixturePlayerBase.position };
    const { fixtureHarbor, fixturePlayerBase } = sim.pois;
    sim.pois = { fixtureHarbor, fixturePlayerBase };
    const start = sim.currentTime;
    const stamina = sim.members[0].stamina;
    const controller = new RegionController(sim, synchronizeRegion);
    controller.setTravelMode(mode);
    controller.moveToPoi('fixtureHarbor');
    controller.advance(24);
    expect(sim.currentTime - start).toBe(60 * 60_000);
    expect(controller.hud.getState().paused).toBe(false);
    controller.advance(16);
    expect(controller.hud.getState().arrivedPoiId).toBe('fixtureHarbor');
    expect((sim.currentTime - start) / 60_000).toBeCloseTo(minutes, 2);

    // На обратном пути отряд проходит только расстояние между границами контакта.
    const departure = sim.currentTime;
    controller.declineEntry();
    controller.moveToPoi('fixturePlayerBase');
    controller.advance(40);
    expect(controller.hud.getState().arrivedPoiId).toBe('fixturePlayerBase');
    expect(sim.currentTime - departure).toBeGreaterThanOrEqual(60 * 60_000);
    expect(sim.members[0].stamina).toBe(stamina);
  });
});
