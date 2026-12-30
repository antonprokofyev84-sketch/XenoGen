import { produce } from 'immer';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';

import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import {
  GAME_MINUTES_PER_REAL_SECOND,
  GROUP_NO_ATTACK_MINUTES,
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
  PLAYER_REGION_SPEED,
  REGION_POI_CONTACT_DISTANCE,
} from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { synchronizeRegion } from '@/features/RegionMap/regionWorld';
import type { StoreState } from '@/state/useGameState';
import { useGameState } from '@/state/useGameState';
import { restingStaminaRecovery } from '@/systems/characters/stamina';
import { resolveInteractionOptions } from '@/systems/interaction/resolveOptions';
import { advanceGroupAwareness } from '@/systems/region/groupAwareness';
import * as reactions from '@/systems/region/groupReaction';
import { regionDistance } from '@/systems/region/movement';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { stepRegion } from '@/systems/region/stepRegion';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { createPoiNode } from '@/systems/world/initialWorldFactory';
import {
  markFixturePoiForRemoval,
  setFixtureRegionTime,
  startRegionGame,
} from '@/systems/world/testRegionEntry';
import type { GroupReaction } from '@/types/groupReaction.types';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { CellNode, NonCellPoiNode } from '@/types/worldNode.types';

const id = 'fixtureAggressiveGroup';
const hunterSpeed = 31 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE;
const state = () => useGameState.getState();
const poi = (target = id) => state().poiSlice.pois[target] as NonCellPoiNode;
const update = (operation: (draft: StoreState) => void) =>
  useGameState.setState(produce(state(), operation));
const controller = () => new RegionController(createRegionSimulation(state()), synchronizeRegion);
const read = () => {
  while (state().interactionSlice.currentInteraction?.currentEntry)
    state().interactionSlice.actions.continueInteraction();
};
const act = (action: string) => {
  state().interactionSlice.actions.performAction(action);
  read();
};
const frame = () => state().interactionSlice.currentInteraction?.activeFrameId;
const actions = () =>
  Object.values(resolveInteractionOptions(state()).actions)
    .flat()
    .map((action) => action.actionId);
function remember(reaction: GroupReaction, ignoreMinutes = 0) {
  update((draft) => {
    const group = draft.poiSlice.pois[id] as NonCellPoiNode;
    // Bootstrap initializes awareness and region positions for every mobile fixture.
    const awareness = group.group!.awareness;
    if (reaction === 'aggressive' && !ignoreMinutes)
      awareness.maneuver = {
        type: 'pursue',
        task: 'moveToLastKnown',
        targetId: PLAYER_REGION_ACTOR_ID,
      };
    awareness.observations[PLAYER_REGION_ACTOR_ID] = {
      priorityScore: 0,
      until: draft.world.currentTime + 60 * 60000,
      ...reactions.scriptedDecision(reaction),
      lastSeenAt: draft.world.currentTime,
      lastKnownComposition: { headcount: 1, fighterPower: 1 },
      lastKnownPosition: { x: 700, y: 800 },
      ...(ignoreMinutes > 0
        ? { ignoreUntil: draft.world.currentTime + ignoreMinutes * 60000 }
        : {}),
    };
  });
}
function enter() {
  const instance = controller();
  instance.moveToPoi(id);
  instance.advance(10);
  if (state().ui.currentScreen === 'regionMap') instance.confirmEntry();
  read();
  return instance;
}
function contact() {
  update((draft) => {
    // Bootstrap created this region; place the party in contact for pause-only entry.
    draft.party.regionPosition = { x: 600, y: 800 };
    (draft.poiSlice.pois[id] as NonCellPoiNode).details.discoveryState = 'revealed';
  });
}
beforeEach(() => {
  startRegionGame();
  state().inventory.actions.modifyMoney('protagonist', 100);
  for (const other of ['fixtureCaravan', 'fixturePatrol', 'fixtureCowardlyGroup'])
    markFixturePoiForRemoval(other);
  update((draft) => {
    const group = draft.poiSlice.pois[id] as NonCellPoiNode;
    group.regionPosition = { x: 600, y: 800 };
    // Сценарии синхронизации входа используют обычный ход на пороге запаса погони.
    group.group!.stamina = 20;
    group.details.discoveryState = 'hidden';
    // Starting runtime is initialized by bootstrap.
    draft.party.regionPosition = { x: 700, y: 800 };
    draft.characters.byId.protagonist.stamina = 20;
    (draft.poiSlice.pois.fixtureStealthGroup as NonCellPoiNode).regionPosition = {
      x: 1500,
      y: 100,
    };
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  configureGameRng({ mode: 'random' });
});

describe('Player interception and shared entry', () => {
  it.each([-1, 0, 1])(
    'resolves interception %i ms relative to arrival at an unknown POI',
    (offset) => {
      remember('aggressive');
      const sim = createRegionSimulation(state());
      const target = { type: 'poi', poiId: 'fixtureHub' } as const;
      const site = sim.pois[target.poiId];
      const arrival = 0.05;
      const contact = arrival + offset / 60_000;
      const edge = sim.partyPosition.x - REGION_POI_CONTACT_DISTANCE;
      site.position = { x: edge - PLAYER_REGION_SPEED * arrival, y: sim.partyPosition.y };
      site.discoveryState = 'unknown';
      sim.pois[id].position.x = edge - (PLAYER_REGION_SPEED + hunterSpeed) * contact;
      sim.partyActivity = target;

      const result = stepRegion(sim, arrival);
      expect(result.minutes).toBeLessThanOrEqual(arrival);
      expect(result.minutes).toBeCloseTo(Math.min(arrival, contact), 10);
      expect(result.interception?.poiIds).toEqual(offset <= 0 ? [id] : undefined);
      expect(result.pauseReason).toEqual(offset < 0 ? null : { type: 'arrived', target });
      expect(site.discoveryState).toBe(offset < 0 ? 'unknown' : 'revealed');
      expect(sim.partyActivity).toEqual(offset < 0 ? target : null);
    },
  );

  it('stops at the end of rest before a later interception in the same step', () => {
    remember('aggressive');
    const sim = createRegionSimulation(state());
    // Из шести секунд шага отдых занимает три, а преследователь догонит партию через пять.
    sim.partyActivity = { type: 'rest', until: sim.currentTime + 3000 };
    sim.pois[id].position.x =
      sim.partyPosition.x - REGION_POI_CONTACT_DISTANCE - hunterSpeed * (5 / 60);

    expect(stepRegion(sim, 0.1)).toEqual({
      minutes: 3 / 60,
      pauseReason: { type: 'restCompleted' },
      interception: null,
    });
    const next = stepRegion(sim, 0.1);
    expect(next.minutes).toBeCloseTo(2 / 60, 10);
    expect(next.interception?.poiIds).toEqual([id]);
  });

  it.each(['city', 'camp'])(
    'preserves %s completion when the pursuer closes at contact',
    (kind) => {
      const boundary = new Date('2069-05-10T12:00:00').getTime();
      update((draft) => {
        draft.world.currentTime = boundary - 6000;
        if (kind === 'camp') {
          // В стартовом регионе осталось шесть секунд до конца часового отдыха.
          draft.party.regionActivity = { type: 'rest', until: boundary };
        }
        const hunter = draft.poiSlice.pois[id] as NonCellPoiNode;
        // Изолируем завершение пути или отдыха от автопаузы разведки в полдень.
        hunter.details.discoveryDifficulty = 100;
        const travel = kind === 'city' ? PLAYER_REGION_SPEED * 0.1 : 0;
        const contactX = 700 - REGION_POI_CONTACT_DISTANCE - travel;
        hunter.regionPosition = { x: contactX - hunterSpeed * 0.1, y: 800 };
        hunter.schedule = {
          early_morning: 'open',
          morning: 'open',
          afternoon: 'closed',
          evening: 'open',
          night: 'open',
          late_night: 'open',
        };
        (draft.poiSlice.pois.fixtureHub as NonCellPoiNode).regionPosition = {
          x: contactX,
          y: 800,
        };
      });
      remember('aggressive');
      const instance = controller();
      if (kind === 'city') instance.moveToPoi('fixtureHub');
      else instance.togglePause();
      instance.advance(0.1);
      expect(poi().details.discoveryState).toBe('hidden');
      expect(state().world.currentTime).toBe(boundary);
      expect(instance.hud.getState()).toMatchObject({
        paused: true,
        target: null,
        arrivedPoiId: kind === 'city' ? 'fixtureHub' : null,
        camp: kind === 'camp' ? { type: 'idle' } : null,
      });
    },
  );
  it('lets the world recheck a closed pursuer at noon without a controller boundary', () => {
    const noon = new Date('2069-05-10T12:00:00').getTime();
    setFixtureRegionTime(noon - 6000);
    remember('aggressive');
    const sim = createRegionSimulation(state());
    const hunter = sim.pois[id];
    hunter.entryBlock = 'closed';
    hunter.position.x = sim.partyPosition.x - REGION_POI_CONTACT_DISTANCE - hunterSpeed * 0.1;

    const result = stepRegion(sim, 0.1);
    expect(sim.currentTime).toBe(noon);
    expect(result.interception).toEqual({ type: 'intercept', poiIds: [id], scoutDue: true });
  });

  it.each([
    ['open', 'open'],
    ['open', 'closed'],
    ['closed', 'open'],
  ] as const)(
    'finishes a simultaneous scout and interception in one commit when entry goes from %s to %s',
    (morning, entry) => {
      const noon = new Date('2069-05-10T12:00:00').getTime();
      update((draft) => {
        draft.world.currentTime = noon - 6000;
        const hunter = draft.poiSlice.pois[id] as NonCellPoiNode;
        hunter.regionPosition = {
          x: 700 - REGION_POI_CONTACT_DISTANCE - hunterSpeed * 0.1,
          y: 800,
        };
        hunter.details.discoveryDifficulty = 0;
        hunter.schedule = {
          early_morning: 'open',
          morning,
          afternoon: entry,
          evening: 'open',
          night: 'open',
          late_night: 'open',
        };
      });
      remember('aggressive');
      const instance = controller();
      const changed = vi.fn();
      const unsubscribe = useGameState.subscribe(changed);
      instance.togglePause();
      instance.advance(0.1);
      unsubscribe();
      expect(changed).toHaveBeenCalledTimes(1);
      expect(state().world.currentTime).toBe(noon);
      expect(poi().details.discoveryState).toBe('revealed');
      expect(state().ui.currentScreen).toBe(entry === 'open' ? 'poiView' : 'regionMap');
      expect(instance.hud.getState().paused).toBe(true);
    },
  );
  it('cancels the intercept when the hunter chooses another target on contact', () => {
    remember('aggressive');
    update((draft) => {
      const hunter = draft.poiSlice.pois[id] as NonCellPoiNode;
      hunter.regionPosition = { x: 700 - REGION_POI_CONTACT_DISTANCE - hunterSpeed * 0.1, y: 800 };
      draft.world.currentTime += 4.9 * 60_000;
      const other = draft.poiSlice.pois.fixtureStealthGroup as NonCellPoiNode;
      other.templateId = 'fixtureCowardlyGroup';
      other.regionPosition = { x: 800, y: 800 };
      other.details.discoveryDifficulty = 0;
      other.details.faction = 'scavengers';
    });
    configureGameRng({ mode: 'seeded', seed: 3 });
    const instance = controller();
    instance.togglePause();
    instance.advance(0.1);
    expect(instance.getSimulation().pois[id].group?.awareness.maneuver).toMatchObject({
      type: 'pursue',
      targetId: 'fixtureStealthGroup',
    });
    expect(state().ui.currentScreen).toBe('regionMap');
    expect(poi().details.discoveryState).toBe('hidden');
  });
  it.each(['closing', 'opening', 'expiry'] as const)(
    'rechecks entry on %s at the exact interception time',
    (change) => {
      const boundary = new Date(
        change === 'expiry' ? '2069-05-11T00:00:00' : '2069-05-10T12:00:00',
      ).getTime();
      update((draft) => {
        draft.world.currentTime = boundary - 6000;
        const group = draft.poiSlice.pois[id] as NonCellPoiNode;
        group.regionPosition = {
          x: 700 - REGION_POI_CONTACT_DISTANCE - (PLAYER_REGION_SPEED + hunterSpeed) * 0.1,
          y: 800,
        };
        // В этом сценарии группа может раскрыться только при доступном перехвате.
        group.details.discoveryDifficulty = 100;
        if (change === 'expiry') group.details.lifetimeDaysLeft = 1;
        else
          group.schedule = {
            early_morning: 'open',
            morning: change === 'closing' ? 'open' : 'closed',
            afternoon: change === 'closing' ? 'closed' : 'open',
            evening: 'open',
            night: 'open',
            late_night: 'open',
          };
      });
      remember('aggressive');
      const instance = controller();
      instance.moveToPoint({ x: 0, y: 800 });
      instance.advance(0.3 / GAME_MINUTES_PER_REAL_SECOND);
      if (change === 'closing') {
        expect(instance.getSimulation().currentTime).toBe(boundary + 12000);
        expect(instance.hud.getState()).toMatchObject({ paused: false, target: { type: 'point' } });
        return;
      }
      expect(state().ui.currentScreen).toBe('poiView');
      expect(state().world.currentTime).toBe(boundary);
      if (change === 'expiry') expect(poi().group?.longTermGoal.type).toBe('route');
    },
  );
  it('keeps moving past a pursuer whose entry is disabled', () => {
    remember('aggressive');
    update((draft) => {
      (draft.poiSlice.pois[id] as NonCellPoiNode).details.isEntryDisabled = true;
    });
    const instance = controller();
    const start = state().world.currentTime;
    instance.moveToPoint({ x: 0, y: 800 });
    instance.advance(4 / GAME_MINUTES_PER_REAL_SECOND);
    expect(instance.getSimulation().currentTime).toBe(start + 4 * 60_000);
    expect(instance.hud.getState()).toMatchObject({ paused: false, target: { type: 'point' } });
    expect(state().ui.currentScreen).toBe('regionMap');
  });
  it.each(['arrived', 'restCompleted'])(
    'applies %s when an interception expires at the same instant',
    (kind) => {
      remember('aggressive');
      const sim = createRegionSimulation(state());
      const moving = kind === 'arrived';
      const end = sim.currentTime + 60000;
      const contactX = 700 + REGION_POI_CONTACT_DISTANCE + (moving ? PLAYER_REGION_SPEED : 0);
      sim.pois[id].position = { x: contactX + hunterSpeed, y: 800 };
      // remember initializes the mobile actor and its player observation.
      const record = sim.pois[id].group!.awareness.observations[PLAYER_REGION_ACTOR_ID];
      record.until = end;
      record.lastKnownPosition = { x: 650, y: 800 };
      if (moving) {
        sim.pois.fixtureHub.position = { x: contactX, y: 800 };
        sim.partyActivity = { type: 'poi', poiId: 'fixtureHub' };
      } else sim.partyActivity = { type: 'rest', until: end };
      expect(stepRegion(sim, 1).pauseReason?.type).toBe(kind);
      expect(sim.partyActivity).toEqual(moving ? null : { type: 'idle' });
      expect(stepRegion(sim, 0.1).minutes).toBeCloseTo(0.1);
    },
  );
  it('detects an unseen player, then intercepts without an extra discovery pause', () => {
    configureGameRng({ mode: 'seeded', seed: 1 });
    const sim = createRegionSimulation(state());
    sim.scout = { perception: 0, scouting: 0 };
    const instance = new RegionController(sim, synchronizeRegion);
    instance.togglePause();
    instance.advance(10);
    read();
    expect(frame()).toBe(`${id}:attack`);
    expect(poi().details.discoveryState).toBe('revealed');
  });
  it('reveals a hidden pursuer and atomically enters its hostile scene, clearing a route to the city', () => {
    remember('aggressive');
    update((draft) => {
      (draft.poiSlice.pois[id] as NonCellPoiNode).regionPosition = { x: 800, y: 870 };
    });
    const instance = controller();
    const start = state().world.currentTime;
    const entered: StoreState[] = [];
    const unsubscribe = useGameState.subscribe((next) => {
      if (next.ui.currentScreen === 'poiView') entered.push(next);
    });
    instance.moveToPoi('fixtureHub');
    instance.advance(20);
    unsubscribe();
    expect(entered).toHaveLength(1);
    expect(frame()).toBe(`${id}:attack`);
    expect(poi().details.discoveryState).toBe('revealed');
    expect(state().world.currentTime).toBeGreaterThan(start);
    expect(entered[0].party.regionActivity).toBeNull();
    expect(actions()).not.toContain('fixture:partWays');
    expect(resolveInteractionOptions(state()).navigation.poiTransitions).toEqual([]);
  });
  it.each([1, 4] as const)(
    'catches a crossing at ×%i before passing through the pursuer',
    (speed) => {
      remember('aggressive');
      const instance = controller();
      const start = state().world.currentTime;
      instance.moveToPoint({ x: 100, y: 800 });
      instance.setSpeed(speed);
      instance.advance(10 / speed);
      read();
      expect(frame()).toBe(`${id}:attack`);
      // The active map and this mobile group have guaranteed positions at contact.
      expect(regionDistance(state().party.regionPosition, poi().regionPosition!)).toBeCloseTo(
        REGION_POI_CONTACT_DISTANCE,
      );
      expect(state().world.currentTime - start).toBe(
        Math.round(
          ((100 - REGION_POI_CONTACT_DISTANCE) / (PLAYER_REGION_SPEED + hunterSpeed)) * 60000,
        ),
      );
    },
  );
  it.each(['neutral', 'cowardly', 'unseen'] as const)(
    'does not intercept a nearby %s player',
    (reaction) => {
      if (reaction !== 'unseen') remember(reaction);
      const instance = controller();
      instance.togglePause();
      instance.advance(1);
      expect(state().ui.currentScreen).toBe('regionMap');
      expect(state().interactionSlice.currentInteraction).toBeNull();
    },
  );
  it('interrupts camp at contact and restores stamina only for the elapsed rest', () => {
    remember('aggressive');
    const instance = controller();
    const start = state().world.currentTime;
    instance.getSimulation().pois[id].discoveryState = 'revealed';
    instance.makeCamp();
    instance.rest(60);
    instance.advance(1);
    read();
    const elapsed = (state().world.currentTime - start) / 60000;
    expect(elapsed).toBeCloseTo((100 - REGION_POI_CONTACT_DISTANCE) / hunterSpeed, 4);
    expect(state().characters.byId.protagonist.stamina).toBeCloseTo(
      20 + restingStaminaRecovery(elapsed),
      4,
    );
    expect(frame()).toBe(`${id}:attack`);
    expect(state().party.regionActivity).toBeNull();
  });
  it('starts the NPC battle before a simultaneous interception of the player', () => {
    remember('aggressive');
    update((draft) => {
      const weak = draft.poiSlice.pois[id] as NonCellPoiNode;
      weak.templateId = 'fixtureCowardlyGroup';
      // Начальная группа из bootstrap теперь играет роль одиночного разведчика.
      weak.population!.headcount = 1;
      const weakSpeed = 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE;
      // Контакт между двумя последовательными проверками наблюдения.
      const time = 3;
      // Bootstrap создал карту до размещения участников встречи.
      draft.party.regionPosition.x = 600 + REGION_POI_CONTACT_DISTANCE + weakSpeed * time;
      const strong = createPoiNode(
        {
          id: 'strong',
          templateId: 'fixtureAggressiveGroup',
          parentId: '0-0',
          regionPosition: {
            x: 600 + REGION_POI_CONTACT_DISTANCE + (weakSpeed + hunterSpeed) * time,
            y: 800,
          },
          details: {},
        },
        draft.poiSlice.pois['0-0'] as CellNode,
        POI_TEMPLATES.fixtureAggressiveGroup,
      );
      // Both nodes come from mobile templates with awareness.
      strong.group!.stamina = 20;
      const memory = strong.group!.awareness;
      memory.maneuver = { type: 'pursue', task: 'moveToLastKnown', targetId: id };
      memory.observations[id] = {
        priorityScore: 0,
        until: draft.world.currentTime + 60000 * 60,
        ...reactions.scriptedDecision('aggressive'),
        lastSeenAt: draft.world.currentTime,
        lastKnownComposition: { headcount: 1, fighterPower: 1 },
        lastKnownPosition: { x: 600, y: 800 },
      };
      draft.poiSlice.pois.strong = strong;
      draft.poiSlice.pois['0-0'].childPoiIds.push('strong');
    });
    const sim = createRegionSimulation(state());
    // This deterministic crossing isolates contacts from new observations before the meeting.
    delete sim.pois[id].group!.scout;
    // createPoiNode initialized the second detector, replaced only on this private simulation.
    delete sim.pois.strong.group!.scout;
    stepRegion(sim, 2);
    const result = stepRegion(sim, 2);
    expect(result.minutes).toBeCloseTo(1);
    expect(result.interception).toBeNull();
    expect(sim.pois[id].discoveryState).toBe('hidden');
    expect(result.pauseReason).toBeNull();
    expect(sim.activeBattles).toMatchObject([{ sides: [[{ poiId: id }], [{ poiId: 'strong' }]] }]);
    expect(sim.defeatedPoiIds).toEqual([]);
  });
});

describe('Encounter choices and pairwise truce', () => {
  it('keeps the first intent through speaking, map observation, re-entry and a paid truce', () => {
    const roll = vi.spyOn(reactions, 'rollWindowContact');
    contact();
    enter();
    expect(poi().group?.awareness.observations.$player).toBeUndefined();
    configureGameRng({ mode: 'seeded', seed: 7 });
    act('fixture:groupSpeak');
    const decision = { intent: 'hostile', action: 'attack' };
    expect(poi().group?.awareness.observations.$player).toMatchObject(decision);
    act('fixture:partWays');
    const sim = createRegionSimulation(state());
    const hunter = sim.pois[id];
    sim.currentTime += 2 * 60_000;
    advanceGroupAwareness(sim, 2, sim.currentTime, { observers: { [id]: hunter }, player: sim });
    expect(hunter.group?.awareness.observations.$player).toMatchObject({
      ...decision,
      lastSeenAt: sim.currentTime,
    });
    expect(hunter.group?.awareness.maneuver).toMatchObject({ type: 'pursue', targetId: '$player' });
    synchronizeRegion(sim);
    expect(poi().group?.awareness.observations.$player).toEqual(
      hunter.group?.awareness.observations.$player,
    );
    enter();
    expect(frame()).toBe(`${id}:attack`);
    const now = state().world.currentTime;
    act('fixture:groupBribe');
    expect(poi().group?.awareness).toMatchObject({
      maneuver: { type: 'ordinary' },
      observations: {
        $player: {
          ...decision,
          action: 'neutral',
          until: now + 24 * 60 * 60_000,
          ignoreUntil: now + 15 * 60_000,
        },
      },
    });
    expect(roll).toHaveBeenCalledTimes(1);
    const next = createSeededRng(7);
    // Два броска при раскрытии и одна проверка видимости на карте.
    for (let i = 0; i < 3; i++) next();
    expect(gameRng()).toBe(next());
  });

  it('pays a bribe once, preserves NPC memory and stays neutral after the truce', () => {
    remember('aggressive');
    contact();
    update((draft) => {
      const group = draft.poiSlice.pois[id] as NonCellPoiNode;
      // Initial mobile awareness exists; use a neutral NPC record unrelated to the player.
      group.group!.awareness.observations.fixtureStealthGroup = {
        priorityScore: 0,
        until: draft.world.currentTime + 60 * 60000,
        ...reactions.scriptedDecision('neutral'),
        lastSeenAt: draft.world.currentTime,
        lastKnownComposition: { headcount: 1, fighterPower: 1 },
        lastKnownPosition: { x: 680, y: 800 },
      };
      // Наблюдателю нужна видимая цель, чтобы продлить запись во время перемирия.
      const bystander = draft.poiSlice.pois.fixtureStealthGroup as NonCellPoiNode;
      bystander.regionPosition = { x: 680, y: 800 };
      bystander.details.discoveryDifficulty = 15;
    });
    const npcMemory = structuredClone(poi().group?.awareness.observations.fixtureStealthGroup);
    assert.isDefined(npcMemory);
    const instance = controller();
    instance.moveToPoi(id);
    instance.confirmEntry();
    read();
    const start = state().world.currentTime;
    const changed = vi.fn();
    const unsubscribe = useGameState.subscribe(changed);
    act('fixture:groupBribe');
    unsubscribe();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(state().inventory.containers.protagonist.money).toBe(90);
    const memory = poi().group?.awareness;
    assert.isDefined(memory);
    expect(memory.observations[PLAYER_REGION_ACTOR_ID]).toMatchObject({
      action: 'neutral',
      ignoreUntil: start + 15 * 60000,
      until: start + 24 * 60 * 60000,
    });
    expect(memory.maneuver).not.toEqual({
      type: 'pursue',
      task: 'moveToLastKnown',
      targetId: PLAYER_REGION_ACTOR_ID,
    });
    expect(memory.observations.fixtureStealthGroup).toEqual(npcMemory);
    expect(state().party.regionActivity).toBeNull();
    const reopened = controller();
    const position = reopened.getSimulation().partyPosition;
    reopened.togglePause();
    reopened.advance(2.1);
    reopened.pause();
    expect(reopened.getSimulation().partyPosition).toEqual(position);
    expect(reopened.getSimulation().pois[id].position).not.toEqual(position);
    expect(
      reopened.getSimulation().pois[id].group?.awareness.observations.fixtureStealthGroup.until,
    ).toBeGreaterThan(npcMemory.until);
    expect(poi().group?.awareness.observations[PLAYER_REGION_ACTOR_ID].until).toBe(
      start + 24 * 60 * 60000,
    );
    const sim = reopened.getSimulation();
    // Resume just after the truce, while the same player memory remains active.
    advanceGroupAwareness(sim, 2, start + 16 * 60000, { player: sim });
    expect(sim.pois[id].group?.awareness.observations[PLAYER_REGION_ACTOR_ID]).toMatchObject({
      until: start + 24 * 60 * 60000,
      action: 'neutral',
    });
  });
  it('leaves an unaffordable bribe disabled and applies no reaction or money change', () => {
    remember('aggressive');
    contact();
    enter();
    state().inventory.actions.modifyMoney('protagonist', -100);
    const before = structuredClone(poi().group?.awareness);
    state().interactionSlice.actions.performAction('fixture:groupBribe');
    expect(frame()).toBe(`${id}:attack`);
    expect(poi().group?.awareness).toEqual(before);
    expect(state().inventory.containers.protagonist.money).toBe(0);
  });
  it('requires a fresh observation after a reprieve', () => {
    update((draft) => {
      const guard = draft.poiSlice.pois[id] as NonCellPoiNode;
      // Охранник остаётся в контакте до повторной проверки после перемирия.
      guard.group!.longTermGoal = { type: 'stationary' };
    });
    remember('aggressive');
    contact();
    enter();
    act('fixture:groupReprieve');
    const start = state().world.currentTime;
    const position = poi().regionPosition;
    const instance = controller();
    instance.togglePause();
    instance.advance((GROUP_NO_ATTACK_MINUTES - 0.1) / GAME_MINUTES_PER_REAL_SECOND);
    instance.pause();
    expect(state().ui.currentScreen).toBe('regionMap');
    expect(poi().regionPosition).toEqual(position);
    expect(state().world.currentTime).toBe(start);
    expect(instance.getSimulation().currentTime).toBe(start + 14.9 * 60000);
    instance.togglePause();
    instance.advance(0.3 / GAME_MINUTES_PER_REAL_SECOND);
    expect(state().ui.currentScreen).toBe('regionMap');
    expect(instance.getSimulation().pois[id].group?.awareness.maneuver.type).toBe('ordinary');
    instance.advance(1);
    read();
    expect(frame()).toBe(`${id}:attack`);
    expect(state().world.currentTime).toBe(start + 16 * 60000);
  });
  it.each([false, true])(
    'does not renew the truce on ordinary exit after a conversation (hour: %s)',
    (talk) => {
      remember('aggressive');
      contact();
      enter();
      act('fixture:groupReprieve');
      const before = poi().group?.awareness.observations[PLAYER_REGION_ACTOR_ID];
      const instance = controller();
      instance.togglePause();
      instance.advance(0.5);
      instance.pause();
      enter();
      if (talk) act('fixture:groupTalk');
      act('fixture:partWays');
      const after = poi().group?.awareness.observations[PLAYER_REGION_ACTOR_ID];
      if (talk) expect(after).toBeUndefined();
      else expect(after?.ignoreUntil).toBe(before?.ignoreUntil);
    },
  );
  it('allows voluntary approach during the truce and preserves it through inventory', () => {
    remember('aggressive');
    contact();
    enter();
    act('fixture:groupReprieve');
    const time = state().world.currentTime;
    const instance = controller();
    instance.navigate('characterDetails');
    state().ui.closeCharacterDetails();
    const next = controller();
    next.moveToPoi(id);
    next.confirmEntry();
    read();
    expect(frame()).toBe(id);
    expect(state().world.currentTime).toBe(time);
    expect(actions()).toContain('fixture:partWays');
    expect(actions()).not.toContain(`${id}:ambush`);
  });
  it('returns from a test battle paused without reopening the encounter immediately', () => {
    remember('aggressive');
    contact();
    enter();
    act(`${id}:fight`);
    expect(frame()).toBe(`${id}:battle`);
    act('fixture:groupEndTestBattle');
    const next = controller();
    expect(next.hud.getState()).toMatchObject({ paused: true, target: null });
    next.togglePause();
    next.advance(1);
    expect(state().ui.currentScreen).toBe('regionMap');
  });
});

describe('Unnoticed approach', () => {
  it.each([false, true])(
    'allows a quiet departure without creating player memory (NPC alert=%s)',
    (npcAlert) => {
      contact();
      if (npcAlert)
        update((draft) => {
          const group = draft.poiSlice.pois[id] as NonCellPoiNode;
          // The mobile fixture's awareness can be alerted about an NPC without knowing the player.
          group.group!.awareness.observations.fixtureStealthGroup = {
            priorityScore: 0,
            until: draft.world.currentTime + 60000 * 60,
            ...reactions.scriptedDecision('cowardly'),
            lastSeenAt: draft.world.currentTime,
            lastKnownComposition: { headcount: 1, fighterPower: 1 },
            lastKnownPosition: { x: 1500, y: 100 },
          };
          group.group!.awareness.maneuver = {
            type: 'flee',
            task: 'evade',
            direction: { x: -1, y: 0 },
          };
        });
      // Arrival reveals an unknown group to the player without revealing the player to that group.
      update((draft) => {
        (draft.poiSlice.pois[id] as NonCellPoiNode).details.discoveryState = 'unknown';
      });
      enter();
      expect(frame()).toBe(`${id}:observe`);
      expect(actions()).toContain(`${id}:ambush`);
      const before = structuredClone(poi().group?.awareness);
      configureGameRng({ mode: 'seeded', seed: 31 });
      act('fixture:groupQuietLeave');
      expect(poi().group?.awareness).toEqual(before);
      expect(poi().group?.awareness.observations[PLAYER_REGION_ACTOR_ID]).toBeUndefined();
      expect(gameRng()).toBe(createSeededRng(31)());
    },
  );
  it('creates one player reaction on speaking and removes the ambush option', () => {
    contact();
    update((draft) => {
      (draft.poiSlice.pois[id] as NonCellPoiNode).details.discoveryState = 'revealed';
    });
    enter();
    configureGameRng({ mode: 'seeded', seed: 7 });
    act('fixture:groupSpeak');
    const rng = createSeededRng(7);
    rng(); // Намерение.
    rng(); // Действие при враждебности.
    expect(gameRng()).toBe(rng());
    expect(frame()).toBe(id);
    expect(actions()).toContain('fixture:partWays');
    expect(actions()).not.toContain(`${id}:ambush`);
    expect(poi().group?.awareness.observations[PLAYER_REGION_ACTOR_ID].action).toBe('attack');
  });
  it('opens the ambush test Frame only while the player is still unseen', () => {
    contact();
    update((draft) => {
      (draft.poiSlice.pois[id] as NonCellPoiNode).details.discoveryState = 'revealed';
    });
    enter();
    act(`${id}:ambush`);
    expect(frame()).toBe(`${id}:battle`);
    expect(poi().group?.awareness.observations[PLAYER_REGION_ACTOR_ID]).toBeDefined();
    act('fixture:groupEndTestBattle');
    expect(state().ui.currentScreen).toBe('regionMap');
  });
  it.each(['neutral', 'cowardly', 'aggressive'] as const)(
    'chooses a scene from actual %s player memory',
    (reaction) => {
      remember(reaction);
      contact();
      update((draft) => {
        (draft.poiSlice.pois[id] as NonCellPoiNode).details.discoveryState = 'revealed';
      });
      enter();
      expect(frame()).toBe(reaction === 'aggressive' ? `${id}:attack` : id);
      expect(actions()).not.toContain(`${id}:ambush`);
    },
  );
  it('can speak to a mobile group without automatic detection and retains that memory', () => {
    const stealth = 'fixtureStealthGroup';
    update((draft) => {
      const target = draft.poiSlice.pois[stealth] as NonCellPoiNode;
      target.regionPosition = { x: 700, y: 800 };
      target.details.discoveryState = 'revealed';
    });
    const instance = controller();
    instance.moveToPoi(stealth);
    instance.confirmEntry();
    read();
    expect(frame()).toBe(`${stealth}:observe`);
    act('fixture:groupSpeak');
    expect(frame()).toBe(stealth);
    act('fixture:partWays');
    expect(poi(stealth).group?.awareness.observations[PLAYER_REGION_ACTOR_ID].action).toBe(
      'neutral',
    );
    expect(createRegionSimulation(state()).pois[stealth].group?.scout).toBeUndefined();
  });
  it('uses an expired player record as unseen while keeping an unrelated NPC alert', () => {
    remember('aggressive');
    contact();
    update((draft) => {
      const group = draft.poiSlice.pois[id] as NonCellPoiNode;
      // remember() created the record; expiration is a normal condition of entry after time in a POI.
      group.group!.awareness.observations[PLAYER_REGION_ACTOR_ID].until = draft.world.currentTime;
    });
    enter();
    expect(frame()).toBe(`${id}:observe`);
    expect(actions()).toContain(`${id}:ambush`);
  });
});

describe('Pursuer at a city exit', () => {
  it.each([1, 61])(
    'preserves entry on pause and handles the alert after a %i-minute visit',
    (minutes) => {
      remember('aggressive');
      update((draft) => {
        const hub = draft.poiSlice.pois.fixtureHub as NonCellPoiNode;
        // The hub has its initial region position; bootstrap created the region runtime.
        draft.party.regionPosition = { ...hub.regionPosition! };
        const hunter = draft.poiSlice.pois[id] as NonCellPoiNode;
        hunter.regionPosition = { x: hub.regionPosition!.x - 40, y: hub.regionPosition!.y };
        // remember() installed this observation; the current visit begins at the hub.
        hunter.group!.awareness.observations[PLAYER_REGION_ACTOR_ID].lastKnownPosition = {
          ...hub.regionPosition!,
        };
      });
      const first = controller();
      first.moveToPoi('fixtureHub');
      first.confirmEntry();
      read();
      state().world.actions.changeTime(minutes);
      state().world.actions.travelToPoi('0-0');
      const time = state().world.currentTime;
      const retry = controller();
      retry.moveToPoi('fixtureHub');
      expect(retry.hud.getState()).toMatchObject({ paused: true, arrivedPoiId: 'fixtureHub' });
      expect(state().world.currentTime).toBe(time);
      retry.declineEntry();
      if (minutes === 61) {
        expect(poi().group?.awareness.observations[PLAYER_REGION_ACTOR_ID]).toBeUndefined();
        retry.togglePause();
        retry.advance(0.1);
        expect(state().ui.currentScreen).toBe('regionMap');
      } else {
        retry.togglePause();
        retry.advance(1.2);
        read();
        expect(frame()).toBe(`${id}:attack`);
      }
    },
  );
});
