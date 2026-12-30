/**
 * Сквозные проверки боёв NPC от контакта на карте до сохранения в мире. Сравниваем
 * открытый регион, повторное открытие и время внутри POI. Проверяем, что потери,
 * помощь и места битвы переживают смену экранов и не применяются повторно.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VALLEY_SOUTH_GATE } from '@/data/initial/fixtures/regions.fixture';
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import {
  GAME_MINUTES_PER_REAL_SECOND,
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
  REGION_POI_CONTACT_DISTANCE,
} from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { synchronizeRegion } from '@/features/RegionMap/regionWorld';
import {
  battlefield,
  battlefieldId,
  controller,
  hunter,
  isolatePair,
  prepare,
  prepareBattlefield,
  prepareTimedBattle,
  read,
  startBattleWorld,
  state,
  update,
  victim,
} from '@/features/RegionMap/testRegionBattle';
import type { BattlePoi } from '@/features/RegionMap/testRegionBattle';
import { poiDraft } from '@/state/gameSlices/poi';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { interventionChance } from '@/systems/region/battleIntervention';
import { battleKey, createParticipant } from '@/systems/region/battleParticipants';
import { battleMembers } from '@/systems/region/battleVolunteers';
import {
  battleContact,
  orderBattleAssist,
  startGroupBattles,
} from '@/systems/region/groupContacts';
import { groupSpeed } from '@/systems/region/groupMovement';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { planGroupStep } from '@/systems/region/groupStep';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { expectMobilePoi, testVolunteerOrder } from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { createPoiNode } from '@/systems/world/initialWorldFactory';
import {
  enterFixtureHub,
  markFixturePoiForRemoval,
  setFixtureRegionTime,
} from '@/systems/world/testRegionEntry';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { CellNode, NonCellPoiNode } from '@/types/worldNode.types';

function battleState(instance: RegionController) {
  const { currentTime, activeBattles, defeatedPoiIds, pois } = instance.getSimulation();
  return structuredClone({
    currentTime,
    activeBattles,
    defeatedPoiIds,
    counts: [pois[hunter]?.group?.headcount, pois[victim]?.group?.headcount],
  });
}
beforeEach(startBattleWorld);
afterEach(() => configureGameRng({ mode: 'random' }));

describe('NPC battle world transactions', () => {
  it.each([hunter, victim])(
    'persists a waiting raider and resolves cancellation after removal of %s',
    (removed) => {
      const sim = createRegionSimulation(state());
      const id = 'fixturePatrol';
      // Патруль и охотник созданы в prepare(), оба преследуют одну цель.
      const patrol = sim.pois[id].group!;
      // В prepare() охотник получил намерение напасть на victim.
      patrol.awareness = structuredClone(sim.pois[hunter].group!.awareness);
      startGroupBattles(
        sim.pois,
        sim.activeBattles,
        [battleContact(hunter, victim)],
        sim.currentTime,
      );
      synchronizeRegion(sim);
      configureGameRng({ mode: 'seeded', seed: 5 });
      const reopened = createRegionSimulation(state());
      expect(reopened.pois[id].group?.awareness.maneuver).toEqual({
        type: 'waitForBattle',
        targetId: victim,
      });
      expect(reopened.activeBattles[0].consideredBy[id]).toBe(true);
      markFixturePoiForRemoval(removed);
      const pending = createRegionSimulation(state());
      expect(pending.activeBattles).toHaveLength(0);
      const next = createSeededRng(5);
      expect(gameRng()).toBe(next()); // Открытие и чтение снимка не бросают реакцию.
      const observer = pending.pois[id].group;
      if (removed === victim) {
        expect(observer?.awareness.maneuver.type).toBe('ordinary');
        expect(observer?.awareness.observations[victim]).toBeUndefined();
      } else {
        // Обычное движение остальных отрядов исключено из проверки случайности.
        pending.pois = { [id]: pending.pois[id], [victim]: pending.pois[victim] };
        planGroupStep(pending);
        expect(observer?.awareness.observations[victim]).toMatchObject({
          intent: 'hostile',
          lastSeenAt: pending.currentTime,
        });
        expect(observer?.awareness.maneuver.type).not.toBe('waitForBattle');
        next();
        planGroupStep(pending);
      }
      expect(gameRng()).toBe(next());
    },
  );

  it('resumes an assist after a sync and cancels it on pending and physical removal', () => {
    // В этой сцене первый динамический ID может получить только место боя.
    markFixturePoiForRemoval('fixtureDogDen');
    setFixtureRegionTime(new Date('2069-05-10T23:56:00').getTime());
    const escort = 'fixturePatrol';
    update((draft) => {
      (draft.poiSlice.pois[escort] as BattlePoi).details.faction = 'independents';
    });
    const sim = createRegionSimulation(state());
    startGroupBattles(
      sim.pois,
      sim.activeBattles,
      [battleContact(hunter, victim)],
      sim.currentTime,
    );
    const battle = sim.activeBattles[0];
    const patrol = expectMobilePoi(sim, escort);
    const group = patrol.group;
    const pStart = interventionChance(
      group.groupReactionRules,
      { side: 1, reason: 'both' },
      battleMembers(sim.pois, battle),
      group,
    );
    expect(pStart).toBeGreaterThan(0);
    const order = {
      ...testVolunteerOrder(1),
      pStart,
      intents: { [hunter]: 'hostile', [victim]: 'sympathetic' } as const,
    };
    orderBattleAssist(sim, escort, battle, order);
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
    expect(reopened.getSimulation().activeBattles[0].consideredBy[escort]).toBe(true);
    expect(resumed.group?.awareness.maneuver).toEqual({
      type: 'assist',
      order,
      battleId: battleKey(battle),
    });
    expect(resumed.group?.awareness.maneuver).not.toBe(patrol.group?.awareness.maneuver);
    expect(resumed.position).toEqual(patrol.position);
    reopened.togglePause();
    reopened.advance(2 / GAME_MINUTES_PER_REAL_SECOND);
    const joined = reopened.getSimulation();
    expect(joined.activeBattles[0]).toMatchObject({
      startedAt: battle.startedAt,
      sides: [[{ poiId: hunter }], [{ poiId: victim }, { poiId: escort }]],
    });
    expect(joined.pois[escort].position).toEqual(battle.position);
    // fixturePatrol — мобильная группа, в исходном снимке пройдена первая минута.
    expect(joined.pois[escort].group?.stamina).toBeCloseTo(patrol.group!.stamina - 2);

    // В мире осталась фиксация первой минуты, когда охрана ещё в пути.
    markFixturePoiForRemoval(victim);
    const pending = createRegionSimulation(state());
    expect(pending.activeBattles).toEqual([]);
    expect(pending.pois[escort].group?.awareness.maneuver).toEqual({ type: 'ordinary' });
    state().world.actions.changeTime(3);
    expect(state().world.regions['0-0']?.activeBattles).toEqual([]);
    const saved = state().poiSlice.pois[escort] as NonCellPoiNode;
    expect(saved.group?.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(battlefield()).toBeUndefined();
  });

  it('cancels the last motive on pending and physical removal without rolling or ending the fight', () => {
    const sim = createRegionSimulation(state());
    const [battle] = startGroupBattles(
      sim.pois,
      sim.activeBattles,
      [battleContact(hunter, victim)],
      sim.currentTime,
    );
    const id = 'fixtureCowardlyGroup';
    battle.sides[1].push(createParticipant('fixtureCaravan', sim.pois.fixtureCaravan));
    orderBattleAssist(sim, id, battle, {
      type: 'volunteer',
      side: 1,
      pStart: 5,
      intents: { [hunter]: 'neutral', [victim]: 'sympathetic', fixtureCaravan: 'neutral' },
    });
    state().world.actions.synchronizeRegion(sim);
    configureGameRng({ mode: 'seeded', seed: 22 });
    markFixturePoiForRemoval(victim);
    const pending = createRegionSimulation(state());
    expect(pending.activeBattles[0].sides[1].map((p) => p.poiId)).toEqual(['fixtureCaravan']);
    expect(pending.activeBattles[0].consideredBy[id]).toBe(true);
    expect(pending.pois[id].group?.awareness.maneuver).toEqual({ type: 'ordinary' });
    const beforeSweep = state().poiSlice.pois[id] as BattlePoi;
    expect(beforeSweep.group.awareness.maneuver).toMatchObject({
      type: 'assist',
      order: { type: 'volunteer' },
    });
    update(poiDraft.sweepPendingRemovals);
    const saved = state().poiSlice.pois[id] as BattlePoi;
    expect(saved.group.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(state().world.regions['0-0']?.activeBattles[0]).toEqual(pending.activeBattles[0]);
    expect(gameRng()).toBe(createSeededRng(22)());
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
    patrol.group!.headcount = 1;
    state().world.actions.synchronizeRegion(sim);
    markFixturePoiForRemoval('fixturePatrol');

    // Созданный тестом мобильный патруль имеет полный набор исходных уровней.
    const { techLevel, prosperity, threat } = patrol.regionLevelOverrides!;
    const losses = [{ lost: 1, techLevel, prosperity, threat }];
    expect(createRegionSimulation(state()).activeBattles[0].departed).toEqual(losses);
    state().world.actions.changeTime(1);
    expect(state().world.regions['0-0']?.activeBattles[0].departed).toEqual(losses);
  });
  it('removes the caravan once, then finishes the escort battle during a visit to town', () => {
    const caravan = 'fixtureCaravan';
    const escort = 'fixturePatrol';
    for (const id of [victim, 'fixtureCowardlyGroup']) markFixturePoiForRemoval(id);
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
    configureGameRng({ mode: 'seeded', seed: 101 });
    startGroupBattles(sim.pois, sim.activeBattles, [battleContact(hunter, caravan)], start);
    const battle = sim.activeBattles[0];
    orderBattleAssist(sim, escort, battle, { type: 'escort', side: 1 });
    const instance = new RegionController(sim, synchronizeRegion);
    instance.togglePause();
    instance.advance(5 / GAME_MINUTES_PER_REAL_SECOND);
    expect(sim.defeatedPoiIds).toEqual([caravan]);
    expect(sim.currentTime).toBe(start + 5 * 60000);
    expect(sim.activeBattles).toHaveLength(1);
    expect(sim.pois[caravan]).toBeUndefined();
    expect(sim.pois[escort].group?.headcount).toBe(1);
    expect(state().poiSlice.pois[caravan]).toBeDefined();
    state().world.actions.synchronizeRegion(sim);
    expect(state().poiSlice.pois[caravan]).toBeUndefined();
    expect(state().poiSlice.pois['0-0'].childPoiIds).not.toContain(caravan);
    const reopened = createRegionSimulation(state());
    expect(reopened.defeatedPoiIds).toEqual([]);
    expect(reopened.activeBattles).toMatchObject([
      {
        sides: [[{ poiId: hunter }], [{ poiId: escort, initialHeadcount: 2 }]],
        queues: [expect.any(Array), [{ poiId: escort, damageTaken: 0 }]],
        departed: [{ lost: 1, prosperity: 9 }],
        startedAt: start,
      },
    ]);
    expect(battlefield()).toBeUndefined();

    enterFixtureHub();
    read();
    state().world.actions.changeTime(5);
    state().world.actions.travelToPoi('0-0');
    expect(state().world.regions['0-0']?.activeBattles).toEqual([]);
    expect(state().poiSlice.pois[escort]).toBeUndefined();
    expect((state().poiSlice.pois[hunter] as BattlePoi).population.headcount).toBe(4);
    // Один караванщик с богатством 9, два охранника и один нападавший с богатством 0.
    expect(battlefield().regionLevelOverrides?.prosperity).toBe(2);
    expect(state().world.regions['0-0']?.nextDynamicPoiSequence).toBe(2);
    expect(createRegionSimulation(state()).defeatedPoiIds).toEqual([]);
  });

  it('shows smoke before scouting and keeps a single known side when reaching the fight and reopening the map', () => {
    prepareTimedBattle(state().world.currentTime + 4 * 60_000);
    state().characters.actions.setSkill(state().characters.protagonistId, 'scouting', 50);
    update((draft) => {
      // prepareTimedBattle ставит группы на дистанцию контакта с центром (687, 800).
      draft.party.regionPosition = { x: 657, y: 800 };
    });
    const instance = controller();
    const hud = instance.hud.getState;
    instance.togglePause();
    instance.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
    expect(hud().battles).toEqual([]);
    const effects = hud().battleEffects;
    expect(effects).toMatchObject([{ type: 'smoke', x: 687, y: 800 }]);
    instance.moveToPoi(hunter);
    instance.moveToPoi(victim);
    expect(hud().target).toBeNull();
    instance.moveToPoint({ x: 687, y: 800 });
    instance.advance(0.9 / GAME_MINUTES_PER_REAL_SECOND);
    expect(hud().battleEffects).toBe(effects);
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
    expect(reopened.hud.getState().battleEffects).toEqual(effects);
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
    expect(hud().battleEffects).toHaveLength(1);
    instance.navigate('characterDetails');
    state().ui.closeCharacterDetails();
    const reopened = controller();
    expect(reopened.hud.getState().battles).toEqual(hud().battles);
    reopened.togglePause();
    reopened.advance(10 / GAME_MINUTES_PER_REAL_SECOND);
    expect(reopened.hud.getState()).toMatchObject({ battles: [], battleEffects: [] });
    expect(reopened.hud.getState().medallions.some(({ id }) => id === hunter)).toBe(true);
  });

  it('preserves every volley and the next roll across pause, inventory and regional overview', () => {
    // В 08:05 бой длится три минуты. Повторное открытие карты сохраняет время контакта.
    const start = new Date('2069-05-10T08:02:00').getTime();
    prepareTimedBattle(start);
    const continuous = controller();
    continuous.togglePause();
    const intervals = [3, 5, 4.9, 0.1, 5, 5];
    const expected = intervals.map((minutes) => {
      continuous.advance(minutes / GAME_MINUTES_PER_REAL_SECOND);
      return battleState(continuous);
    });
    const next = gameRng();
    expect(expected[0].activeBattles[0]).toMatchObject({ startedAt: start, queues: null });
    expect(expected[1].activeBattles[0].queues?.[0][0].damageTaken).toBe(1);
    expect(expected[3].counts).toEqual([5, 6]);
    expect(expected.at(-2)?.defeatedPoiIds).toEqual([]);
    expect(expected.at(-1)).toMatchObject({
      currentTime: start + 23 * 60000,
      defeatedPoiIds: [victim],
      activeBattles: [],
    });

    configureGameRng({ mode: 'seeded', seed: 8292 });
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
      expect(battleState(instance)).toEqual({ ...expected[i], defeatedPoiIds: [] });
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
          startedAt: start,
          queues: [
            Array(5).fill({ poiId: hunter, damageTaken: 0 }),
            Array(6).fill({ poiId: victim, damageTaken: 0 }),
          ],
        },
      ]);
      expect(battleState(controller())).toEqual(checkpoint);
      const site = state().poiSlice.pois.fixtureTempSite as NonCellPoiNode;
      expect(site.details.lifetimeDaysLeft).toBe(clock === '23:50' ? 1 : 2);
      instance.advance(5 / GAME_MINUTES_PER_REAL_SECOND);
      expect(battleState(instance).currentTime).toBe(start + 15 * 60000);
      expect(battleState(controller())).toEqual(checkpoint);
    },
  );

  it.each([
    { entryMinute: 2, seed: 5 },
    { entryMinute: 5, seed: 2 },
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
      expect(battleState(controller())).toEqual({ ...expected, defeatedPoiIds: [] });
      if (entryMinute === 2) {
        expect(expected.activeBattles[0].startedAt).toBe(start);
        expect(expected.counts).toEqual([5, 6]);
      } else {
        expect(expected).toMatchObject({
          currentTime: end,
          defeatedPoiIds: [victim],
          activeBattles: [],
        });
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
        lastKnownComposition: { headcount: 1, fighterPower: 1 },
        lastKnownPosition: { x: 700, y: 800 },
        ...scriptedDecision('cowardly'),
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
    expect(active.startedAt).toBe(
      start + Math.round((travel / (31 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * 1.5)) * 60000),
    );
    expect(active.position).toEqual({ x: 700 - REGION_POI_CONTACT_DISTANCE / 2, y: 800 });
    expect(instance.getSimulation().pois[victim].discoveryState).toBe('hidden');
    instance.advance(30 / GAME_MINUTES_PER_REAL_SECOND);
    expect(instance.getSimulation().defeatedPoiIds).toEqual([victim]);
    expect(instance.getSimulation().activeBattles).toEqual([]);
    const winner = instance.getSimulation().pois[hunter];
    expect(winner.group?.awareness.maneuver.type).toBe('ordinary');
    expect(winner.position).not.toEqual(active.position);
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
    expect(reopened.defeatedPoiIds).toHaveLength(0);
    expect(reopened.pois[victim]).toBeUndefined();
  });
  it('commits both losses and a single battlefield when nobody survives the volley', () => {
    prepareBattlefield();
    update((draft) => {
      (draft.poiSlice.pois[hunter] as BattlePoi).population.headcount = 1;
    });
    // Оба попали. Бросок места битвы 0,169 проходит только при учёте обеих потерь.
    configureGameRng({ mode: 'seeded', seed: 27 });
    const instance = controller();
    instance.togglePause();
    instance.advance(5 / GAME_MINUTES_PER_REAL_SECOND);
    const sim = instance.getSimulation();
    expect(sim.activeBattles).toEqual([]);
    expect(sim.defeatedPoiIds).toEqual([hunter, victim]);
    state().world.actions.synchronizeRegion(sim);
    for (const id of [hunter, victim]) expect(state().poiSlice.pois[id]).toBeUndefined();
    // Повторная передача того же снимка в ту же отметку не создаёт ещё одно место битвы.
    state().world.actions.synchronizeRegion(sim);
    const children = state().poiSlice.pois['0-0'].childPoiIds;
    expect(children.filter((id) => id === battlefieldId)).toHaveLength(1);
    const reopened = createRegionSimulation(state());
    for (const id of [hunter, victim]) {
      expect(state().poiSlice.pois[id]).toBeUndefined();
      expect(state().poiSlice.pois['0-0'].childPoiIds).not.toContain(id);
    }
    expect(reopened.activeBattles).toEqual([]);
    expect(reopened.defeatedPoiIds).toEqual([]);
    expect(reopened.pois[battlefieldId].templateId).toBe('battlefield');
    expect(reopened.nextDynamicPoiSequence).toBe(2);
    const expected = createSeededRng(27);
    for (let i = 0; i < 4; i++) expected();
    expect(gameRng()).toBe(expected());
  });
  it('commits every defeated group from a shared outcome in one transaction', () => {
    const sim = createRegionSimulation(state());
    const winnerIds = [hunter, 'fixtureCaravan'];
    const loserIds = [victim, 'fixturePatrol'];
    for (const id of loserIds) delete sim.pois[id];
    sim.defeatedPoiIds.push(...loserIds);
    const observed: StoreState[] = [];
    const unsubscribe = useGameState.subscribe((value) => observed.push(value));
    state().world.actions.synchronizeRegion(sim);
    unsubscribe();

    expect(observed).toHaveLength(1);
    for (const id of loserIds) expect(state().poiSlice.pois[id]).toBeUndefined();
    for (const id of winnerIds) expect(state().poiSlice.pois[id]).toBeDefined();
    expect(createRegionSimulation(state()).defeatedPoiIds).toEqual([]);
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
    expect(state().party.regionActivity).toBeNull();
    expect(state().poiSlice.pois[victim]).toBeDefined();
    const active = instance.getSimulation().activeBattles;
    expect(active).toHaveLength(1);
    state().ui.closeCharacterDetails();
    const reopened = controller().getSimulation();
    expect(reopened.activeBattles).toEqual(active);
    expect(reopened.activeBattles[0].initiatorId).toBe(hunter);
    expect(reopened.activeBattles[0].sides).not.toBe(active[0].sides);
    expect(reopened.activeBattles[0].sides[0][0]).not.toBe(active[0].sides[0][0]);
    expect(reopened.defeatedPoiIds).toEqual([]);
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
    expect(instance.getSimulation().defeatedPoiIds).toHaveLength(1);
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
      draft.party.regionPosition = { x: 700, y: 800 };
      const speaker = draft.poiSlice.pois[victim] as NonCellPoiNode;
      speaker.details.discoveryState = 'revealed';
      speaker.details.lifetimeDaysLeft = 1;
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
    expect(state().poiSlice.pois[victim]).toMatchObject({
      regionPosition: contact,
      details: { lifetimeDaysLeft: null },
      group: {
        longTermGoal: {
          type: 'route',
          stops: [],
          finish: { type: 'point', position: VALLEY_SOUTH_GATE },
        },
      },
    });
    expect(state().ui.currentScreen).toBe('regionMap');
    expect(controller().hud.getState().paused).toBe(true);
  });
  it('walks an expired stationary group to the gate during catch-up', () => {
    isolatePair();
    markFixturePoiForRemoval(hunter);
    update((draft) => {
      const group = draft.poiSlice.pois[victim] as NonCellPoiNode;
      group.details.lifetimeDaysLeft = 1;
      group.regionPosition = { x: VALLEY_SOUTH_GATE.x, y: VALLEY_SOUTH_GATE.y - 20 };
    });
    enterFixtureHub();
    read();
    state().world.actions.changeTime(24 * 60);
    expect(state().poiSlice.pois[victim]).toMatchObject({
      details: { lifetimeDaysLeft: null },
      group: { longTermGoal: { type: 'route', finish: { position: VALLEY_SOUTH_GATE } } },
    });
    state().world.actions.travelToPoi('0-0');
    expect(state().poiSlice.pois[victim]).toBeUndefined();
    expect(createRegionSimulation(state()).pois[victim]).toBeUndefined();
  });
  it('keeps fighting after a group expires while the player is inside the inn', () => {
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
    expect(state().poiSlice.pois[victim]).toMatchObject({
      details: { lifetimeDaysLeft: null },
      group: { longTermGoal: { type: 'route', finish: { position: VALLEY_SOUTH_GATE } } },
    });
    expect(state().world.regions['0-0']?.activeBattles).toHaveLength(1);
    state().world.actions.travelToPoi('0-0');
    expect(state().ui.currentScreen).toBe('regionMap');
    const sim = createRegionSimulation(state());
    expect(sim.currentTime).toBe(start + 12 * 60000);
    expect(sim.activeBattles).toMatchObject([{ pair: [hunter, victim] }]);
    expect(sim.pois[victim].group?.longTermGoal).toMatchObject({ type: 'route' });
  });
  it('lets the winner head for the exit after its lifetime ended in battle', () => {
    prepareBattlefield(new Date('2069-05-10T23:57:00').getTime());
    update((draft) => {
      (draft.poiSlice.pois[hunter] as NonCellPoiNode).details.lifetimeDaysLeft = 1;
    });
    const instance = controller();
    instance.togglePause();
    instance.advance(3 / GAME_MINUTES_PER_REAL_SECOND);
    const sim = instance.getSimulation();
    expect(sim.activeBattles).toHaveLength(1);
    expect(sim.pois[hunter].group?.longTermGoal).toEqual({
      type: 'route',
      stops: [],
      finish: { type: 'point', position: VALLEY_SOUTH_GATE },
    });
    const contact = { ...sim.pois[hunter].position };
    // Бой начался в 23:57, поэтому первый залп возможен только в 00:05.
    instance.advance(4 / GAME_MINUTES_PER_REAL_SECOND);
    expect(sim.pois[hunter].position).toEqual(contact);
    instance.advance(2 / GAME_MINUTES_PER_REAL_SECOND);
    expect(sim.activeBattles).toEqual([]);
    expect(sim.pois[victim]).toBeUndefined();
    expect(sim.pois[hunter].position.x).toBeLessThan(contact.x);
    expect(sim.pois[hunter].position.y).toBeGreaterThan(contact.y);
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
