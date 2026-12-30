import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import { VALLEY_EAST_GATE } from '@/data/initial/fixtures/regions.fixture';
import { RegionController } from '@/features/RegionMap/RegionController';
import { synchronizeRegion } from '@/features/RegionMap/regionWorld';
import { startingRegion } from '@/features/RegionMap/testPopulatedRegion';
import { useGameState } from '@/state/useGameState';
import { buildActionContext } from '@/systems/interaction/actionContext';
import { evaluateCondition } from '@/systems/interaction/conditions';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { battleContact, startGroupBattles } from '@/systems/region/groupContacts';
import { fleeBattle } from '@/systems/region/groupManeuver';
import { regionPoiPresentation } from '@/systems/region/groupPresentation';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { stepRegion } from '@/systems/region/stepRegion';
import { testObservation } from '@/systems/region/testGroup';
import { configureGameRng, gameRng } from '@/systems/rolls/rng';
import { assertValidInitialData } from '@/systems/validation/validateInitialData';
import { createInitialWorld } from '@/systems/world/initialWorldFactory';
import { markFixturePoiForRemoval } from '@/systems/world/testRegionEntry';
import type { NonCellPoiNode } from '@/types/worldNode.types';

vi.hoisted(() => vi.stubEnv('MODE', 'escort'));
afterAll(() => vi.unstubAllEnvs());
const state = () => useGameState.getState();
const guard = () => state().poiSlice.pois.fixtureHiredGuard as NonCellPoiNode;
const read = () => {
  while (state().interactionSlice.currentInteraction?.currentEntry)
    state().interactionSlice.actions.continueInteraction();
};

beforeEach(() => {
  startingRegion();
});
afterEach(() => configureGameRng({ mode: 'random' }));

const interaction = () => state().interactionSlice.currentInteraction;
const act = (id: string) => state().interactionSlice.actions.performAction(id);
function visit(sim: ReturnType<typeof createRegionSimulation>, id = 'fixtureCaravan') {
  sim.partyPosition = { ...sim.pois[id].position };
  const instance = new RegionController(sim, synchronizeRegion);
  instance.moveToPoi(id);
  instance.confirmEntry();
  read();
}

describe('Player attacks on an escorted group', () => {
  it.each([54, 55])(
    'finishes the ambush after %i minutes, even if a defender died elsewhere',
    (minutes) => {
      visit(startingRegion(2));
      act('fixtureCaravan:ambush');
      read();
      expect(interaction()?.groupDefenderIds).toContain('fixtureHiredGuard');
      state().world.actions.changeTime(minutes);
      act('fixture:groupEndTestBattle');
      expect(state().ui.currentScreen).toBe('regionMap');
      const next = createRegionSimulation(state());
      expect(Boolean(next.pois.fixtureHiredGuard)).toBe(minutes === 54);
      expect(next.pois.fixtureCaravan.group?.awareness.observations.$player.ignoreUntil).toBe(
        next.currentTime + 15 * 60_000,
      );
    },
  );

  it('keeps the short ambush independent of the den and its patrols', () => {
    expect(state().poiSlice.pois.fixtureDogDen).toBeUndefined();
  });

  it.each([
    [-100, 'enemy', 'attack'],
    [80, 'ally', 'neutral'],
  ] as const)(
    'uses the employer’s current reputation %i on the map and in conversation',
    (delta, relation, action) => {
      state().factions.actions.changeReputation('traders', delta);
      const sim = createRegionSimulation(state());
      const { medallions } = regionPoiPresentation(sim);
      expect(medallions.find(({ id }) => id === 'fixtureHiredGuard')).toMatchObject({
        faction: 'mercenarys',
        relation,
      });
      expect(sim.pois.fixtureHiredGuard.group?.reputation).toBe(delta);
      visit(sim, 'fixtureHiredGuard');
      const context = buildActionContext(state());
      expect(evaluateCondition(state(), { type: 'reputation', exact: delta }, context)).toBe(true);
      // Явное условие про самих наёмников проверяет их собственную репутацию.
      expect(
        evaluateCondition(
          state(),
          {
            type: 'reputation',
            factionId: 'mercenarys',
            exact: -10,
          },
          context,
        ),
      ).toBe(true);
      // Первый бросок 1,17% проходит даже при неблагоприятном соотношении сил.
      configureGameRng({ mode: 'seeded', seed: 7 });
      act('fixture:groupSpeak');
      read();
      expect(guard().group?.awareness.observations.$player.action).toBe(action);
    },
  );

  it.each([
    ['fight', 50, 3],
    ['ambush', 50, 3],
    ['fight', 150, 1],
    ['ambush', 150, 1],
  ] as const)(
    'shows the defenders for %s with both guards at distance %i',
    (action, distance, count) => {
      const sim = createRegionSimulation(state());
      const { x, y } = sim.pois.fixtureCaravan.position;
      sim.pois.fixtureHiredGuard.position = { x, y: y - distance };
      sim.pois.fixturePatrol.position = { x, y: y + distance };
      visit(sim);
      if (action === 'fight') {
        act('fixture:groupSpeak');
        read();
      }
      act(`fixtureCaravan:${action}`);
      expect(interaction()?.groupDefenderIds).toHaveLength(count);
      expect(interaction()?.currentEntry?.blocks).toHaveLength(count + 1);
    },
  );

  it.each(['fight', 'ambush'])('checks the support radius at the moment of %s', (action) => {
    const sim = createRegionSimulation(state());
    const { x, y } = sim.pois.fixtureCaravan.position;
    sim.pois.fixtureHiredGuard.position = { x: x + 80, y };
    sim.pois.fixturePatrol.position = { x: x - 80.01, y };
    visit(sim);
    if (action === 'fight') {
      act('fixture:groupSpeak');
      read();
      expect(guard().group?.awareness.observations.$player).toBeUndefined();
    }
    act(`fixtureCaravan:${action}`);
    expect(interaction()).toMatchObject({
      activeFrameId: 'fixtureCaravan:battle',
      groupDefenderIds: ['fixtureCaravan', 'fixtureHiredGuard'],
      currentEntry: {
        blocks: [
          'Test battle · Identified defenders',
          'Caravan · 1 fighter · Power 1',
          'Patrol · 2 fighters · Power 3.2',
        ],
      },
    });
    expect(state().world.regions['0-0']?.activeBattles).toEqual([]);
    read();
    act('fixture:groupEndTestBattle');
    expect(state().ui.currentScreen).toBe('regionMap');
    const next = createRegionSimulation(state());
    for (const id of ['fixtureCaravan', 'fixtureHiredGuard']) {
      expect(next.pois[id].group?.awareness.observations.$player.ignoreUntil).toBe(
        next.currentTime + 15 * 60_000,
      );
    }
    expect(next.pois.fixturePatrol.group?.awareness.observations.$player).toBeUndefined();
    visit(next);
    expect(interaction()?.activeFrameId).toBe('fixtureCaravan');
    expect(interaction()?.groupDefenderIds).toBeUndefined();
  });

  it('lets guards catch up during a conversation and omits the unidentified guard from the log', () => {
    markFixturePoiForRemoval('fixtureAggressiveGroup');
    const sim = createRegionSimulation(state());
    sim.pois.fixtureHiredGuard.position.x += 300;
    sim.pois.fixtureHiredGuard.discoveryState = 'hidden';
    visit(sim);
    act('fixture:groupSpeak');
    read();
    act('fixture:groupTalk');
    read();
    act('fixtureCaravan:fight');
    expect(interaction()?.groupDefenderIds).toEqual([
      'fixtureCaravan',
      'fixtureHiredGuard',
      'fixturePatrol',
    ]);
    expect(interaction()?.currentEntry?.blocks).toHaveLength(3);
    expect(guard().details.discoveryState).toBe('hidden');
    expect(guard().group?.awareness.observations.$player).toBeDefined();
  });

  it('leaves a guard in its own ongoing battle', () => {
    const sim = createRegionSimulation(state());
    startGroupBattles(
      sim.pois,
      sim.activeBattles,
      [battleContact('fixtureAggressiveGroup', 'fixtureHiredGuard')],
      sim.currentTime,
    );
    visit(sim);
    act('fixtureCaravan:ambush');
    expect(interaction()?.groupDefenderIds).toEqual(['fixtureCaravan', 'fixturePatrol']);
    expect(guard().group?.awareness.observations.$player).toBeUndefined();
    expect(state().world.regions['0-0']?.activeBattles).toEqual(sim.activeBattles);
  });

  it('excludes a guard marked for removal before the daily sweep', () => {
    markFixturePoiForRemoval('fixtureHiredGuard');
    visit(createRegionSimulation(state()));
    act('fixtureCaravan:ambush');
    expect(interaction()?.groupDefenderIds).toEqual(['fixtureCaravan', 'fixturePatrol']);
  });

  it('allows quiet departure and later ambushes an isolated guard without drawing in the caravan', () => {
    visit(createRegionSimulation(state()));
    act('fixture:groupQuietLeave');
    const next = createRegionSimulation(state());
    for (const poi of Object.values(next.pois)) {
      expect(poi.group?.awareness.observations.$player).toBeUndefined();
    }
    visit(next, 'fixtureHiredGuard');
    act('fixturePatrol:ambush');
    expect(interaction()?.groupDefenderIds).toEqual(['fixtureHiredGuard']);
  });
});

describe('Escort fixture in the world', () => {
  it('links an earlier mercenary placement to the actual faction of a later employer', () => {
    const bundle = createInitialDataBundle();
    // В расстановке засады караван находится в стартовой долине.
    const placements = [...bundle.poisByCell['0-0']!]
      .reverse()
      .map((poi) =>
        poi.id === 'fixtureCaravan'
          ? { ...poi, details: { ...poi.details, faction: 'scavengers' } }
          : poi,
      );
    const poisByCell = { ...bundle.poisByCell, '0-0': placements };
    assertValidInitialData({ ...bundle, poisByCell });
    const nodes = createInitialWorld(bundle.cells, poisByCell, bundle.poiTemplates);
    const hired = nodes.fixtureHiredGuard as NonCellPoiNode;
    expect(hired.group?.employerFactionId).toBe('scavengers');
    expect(hired.details.faction).toBe('mercenarys');
    const local = nodes.fixturePatrol as NonCellPoiNode;
    expect(local.group?.employerFactionId).toBeUndefined();
  });

  it('shows the convoy and raiders alongside three landmarks on the initial pause', () => {
    const sim = createRegionSimulation(state());
    const { medallions, poiEffects } = regionPoiPresentation(sim);
    expect(poiEffects).toEqual([]);
    expect(medallions.map(({ id }) => id).sort()).toEqual([
      'fixtureAggressiveGroup',
      'fixtureCaravan',
      'fixtureHarbor',
      'fixtureHiredGuard',
      'fixtureHub',
      'fixturePatrol',
      'fixturePlayerBase',
    ]);
    for (const { id } of medallions) expect(sim.pois[id].discoveryState).toBe('revealed');
  });

  it('creates a weak wealthy caravan with two independent guards and validates the loaded registries', () => {
    assertValidInitialData(createInitialDataBundle());
    const { pois } = createRegionSimulation(state());
    expect(pois.fixtureCaravan.group).toMatchObject({
      headcount: 1,
      fighterPower: 1,
    });
    expect(pois.fixtureCaravan.regionLevelOverrides).toEqual({
      techLevel: 0,
      threat: 0,
      prosperity: 9,
      contamination: 0,
    });
    expect(pois.fixturePatrol.group?.longTermGoal).toMatchObject({
      type: 'escort',
      escortTargetId: 'fixtureCaravan',
    });
    expect(pois.fixtureHiredGuard.group).toMatchObject({
      faction: 'mercenarys',
      employerFactionId: 'traders',
    });
    expect(pois.fixturePatrol.group?.longTermGoal).not.toBe(
      pois.fixtureHiredGuard.group?.longTermGoal,
    );
  });

  it('holds a talking guard for an hour and resumes escorting from the same position', () => {
    markFixturePoiForRemoval('fixtureAggressiveGroup');
    const sim = createRegionSimulation(state());
    const poi = sim.pois.fixtureHiredGuard;
    sim.partyPosition = { ...poi.position };
    // Охранник из расстановки escort — мобильный собеседник.
    poi.group!.awareness.observations.$player = testObservation(
      sim.partyPosition,
      scriptedDecision('neutral'),
      { time: sim.currentTime },
    );
    const instance = new RegionController(sim, synchronizeRegion);
    instance.moveToPoi('fixtureHiredGuard');
    instance.confirmEntry();
    read();
    expect(state().party.currentPartyPosition).toBe('fixtureHiredGuard');
    const start = state().world.currentTime;
    state().interactionSlice.actions.performAction('fixture:groupTalk');
    read();
    state().interactionSlice.actions.performAction('fixture:partWays');
    expect(state().world.currentTime).toBe(start + 60 * 60_000);
    expect(state().ui.currentScreen).toBe('regionMap');
    expect(guard().regionPosition).toEqual(poi.position);
    const resumed = createRegionSimulation(state());
    expect(resumed.pois.fixtureCaravan.position).not.toEqual(sim.pois.fixtureCaravan.position);
    stepRegion(resumed, 0.1);
    expect(resumed.pois.fixtureHiredGuard.position).not.toEqual(poi.position);
    expect(guard().group?.longTermGoal.type).toBe('escort');
  });

  it('persists an alarm separately from sightings and cancels it when its source leaves', () => {
    const sim = createRegionSimulation(state());
    const source = sim.pois.fixtureAggressiveGroup;
    // В стартовой расстановке fixtureCaravan — мобильная группа с охраной.
    const caravan = sim.pois.fixtureCaravan.group!;
    fleeBattle(caravan, 'fixtureAggressiveGroup', source.position, sim.currentTime);
    synchronizeRegion(sim);
    const reopened = createRegionSimulation(state());
    const memory = reopened.pois.fixtureCaravan.group?.awareness;
    expect(memory?.battleAlarms?.fixtureAggressiveGroup.position).toEqual(source.position);
    expect(memory?.observations.fixtureAggressiveGroup).toBeUndefined();
    markFixturePoiForRemoval('fixtureAggressiveGroup');
    const resumed = createRegionSimulation(state());
    expect(resumed.pois.fixtureCaravan.group?.awareness).toMatchObject({
      maneuver: { type: 'ordinary' },
    });
    expect(resumed.pois.fixtureCaravan.group?.awareness.battleAlarms).toBeUndefined();
  });

  it('publishes the raid immediately when a click falls just after contact within a step', () => {
    const selectRaider = (timestamp: number) => {
      const controller = new RegionController(startingRegion(2), synchronizeRegion);
      controller.setSpeed(1, 0);
      controller.moveToPoi('fixtureAggressiveGroup', timestamp);
      return controller;
    };
    // В засаде с seed 2 контакт приходится между 2565 и 2566 мс реального времени.
    const before = selectRaider(2565);
    expect(before.hud.getState().target).toEqual({ type: 'poi', poiId: 'fixtureAggressiveGroup' });
    before.advance(0.04);
    expect(before.hud.getState()).toMatchObject({ paused: true, targetLost: true });
    const nextRoll = gameRng();

    const after = selectRaider(2566);
    expect(after.getSimulation().activeBattles).toHaveLength(1);
    const live = after.hud.getState();
    expect(live).toMatchObject({ paused: false, target: null, targetLost: false });
    expect(live.battles).toHaveLength(1);
    expect(live.battleEffects).toMatchObject([{ type: 'smoke' }]);
    expect(live.medallions.map(({ id }) => id)).not.toContain('fixtureAggressiveGroup');
    expect(gameRng()).toBe(nextRoll);
  });

  it('starts a raid from the initial positions without scripted orders', () => {
    const sim = startingRegion(2);
    for (let i = 0; i < 600 && sim.activeBattles.length === 0; i++) stepRegion(sim, 0.1);
    expect(sim.activeBattles[0]).toMatchObject({
      initiatorId: 'fixtureAggressiveGroup',
      discoveryState: 'revealed',
    });
    const battle = sim.activeBattles[0];
    // В этой расстановке на момент контакта оба патруля внутри радиуса защиты.
    expect(battle.sides[1].map(({ poiId }) => poiId)).toEqual([
      'fixtureCaravan',
      'fixtureHiredGuard',
      'fixturePatrol',
    ]);
  });

  it('sends the mercenaries out of the region and releases the local patrol after removal', () => {
    markFixturePoiForRemoval('fixtureAggressiveGroup');
    markFixturePoiForRemoval('fixtureCaravan');
    expect(guard().group?.longTermGoal).toEqual({
      type: 'route',
      stops: [],
      finish: { type: 'point', position: VALLEY_EAST_GATE },
    });
    const sim = createRegionSimulation(state());
    expect(sim.pois.fixtureCaravan).toBeUndefined();
    stepRegion(sim, 0.1);
    expect(sim.pois.fixturePatrol.group?.longTermGoal).toMatchObject({
      type: 'wander',
      waypoint: expect.anything(),
    });
    synchronizeRegion(sim);
    state().factions.actions.changeReputation('traders', 70);
    const reopened = createRegionSimulation(state());
    expect(reopened.pois.fixtureHiredGuard.group).toMatchObject({
      employerFactionId: 'traders',
      reputation: 70,
      longTermGoal: { type: 'route', finish: { type: 'point', position: VALLEY_EAST_GATE } },
    });
    reopened.currentTime += 240 * 60_000;
    catchUpGroups(reopened, 240);
    expect(reopened.departedPoiIds).toEqual(['fixtureHiredGuard']);
    synchronizeRegion(reopened);
    expect(state().poiSlice.pois.fixtureHiredGuard).toBeUndefined();
    expect(state().poiSlice.pois.fixturePatrol).toBeDefined();
  });
});
