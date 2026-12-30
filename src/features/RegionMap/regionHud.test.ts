import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { GameIcon } from '@/components/GameHud/GameIcon';
import { VALLEY_EAST_GATE, VALLEY_SOUTH_GATE } from '@/data/initial/fixtures/regions.fixture';
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { GroupArt, MotionArrows, PlaceArt } from '@/features/RegionMap/MarkerArt';
import { ArrivalPanel, CampPanel } from '@/features/RegionMap/RegionActionPanels';
import { RegionController } from '@/features/RegionMap/RegionController';
import { RegionMap } from '@/features/RegionMap/RegionMap';
import * as projection from '@/features/RegionMap/mapTransform';
import { applyPlayerTestSettings, synchronizeRegion } from '@/features/RegionMap/regionWorld';
import { StrategicMap } from '@/features/StrategicMap/StrategicMap';
import { useGameState } from '@/state/useGameState';
import type { StoreState } from '@/state/useGameState';
import { battleKey, createParticipant } from '@/systems/region/battleParticipants';
import { createRegionPlace } from '@/systems/region/createRegionPlace';
import { battleContact, startGroupBattles } from '@/systems/region/groupContacts';
import { regionPoiPresentation } from '@/systems/region/groupPresentation';
import { scriptedDecision } from '@/systems/region/groupReaction';
import * as snapshots from '@/systems/region/snapshot';
import { configureGameRng } from '@/systems/rolls/rng';
import {
  markFixturePoiForRemoval,
  setFixtureRegionTime,
  startRegionGame,
} from '@/systems/world/testRegionEntry';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import { POI_CATEGORIES } from '@/types/poiContent.types';
import type { PoiDiscoveryState } from '@/types/region.types';
import { REGION_MAP_EFFECT_TYPES } from '@/types/region.types';

// При рендере без DOM Zustand берёт состояние до bootstrap. Здесь нужен снимок новой игры.
vi.mock('@/state/useGameState', async (importOriginal) => {
  const store = await importOriginal<typeof import('@/state/useGameState')>();
  const select = (selector: (state: StoreState) => unknown) =>
    selector(store.useGameState.getState());
  return { ...store, useGameState: Object.assign(select, store.useGameState) };
});

beforeEach(() => {
  startRegionGame();
});
afterEach(() => {
  vi.restoreAllMocks();
  configureGameRng({ mode: 'random' });
});

it('renders each configured map effect independently of a hidden POI marker', ({
  onTestFinished,
}) => {
  const sim = snapshots.createRegionSimulation(useGameState.getState());
  const cache = sim.pois.fixtureRegionCache;
  sim.pois = { fixtureRegionCache: cache };
  vi.spyOn(snapshots, 'createRegionSimulation').mockReturnValue(sim);
  const template = POI_TEMPLATES[cache.templateId];
  onTestFinished(() => {
    POI_TEMPLATES[cache.templateId] = template;
  });
  for (const type of REGION_MAP_EFFECT_TYPES) {
    POI_TEMPLATES[cache.templateId] = { ...template, mapEffect: { type, visibility: 'always' } };
    const map = renderToStaticMarkup(createElement(RegionMap));
    expect(map).toContain(`data-effect="${type}" data-source="poi"`);
    expect(regionPoiPresentation(sim).medallions).toEqual([]);
  }
});

it('shows the cell prosperity as the automatic choice while the override is active', () => {
  const map = () => renderToStaticMarkup(createElement(RegionMap));
  const automatic = 'placeholder="Automatic: 3"';
  expect(map()).toContain(automatic);
  expect(applyPlayerTestSettings({ playerProsperity: 9 }).prosperity).toBe(9);
  expect(map()).toContain(automatic);
  expect(applyPlayerTestSettings({ playerProsperity: null }).prosperity).toBe(3);
});

it.each([-0.02, 0, 0.02, 0.05])('uses actual %s SP for the portrait warning', (stamina) => {
  useGameState.getState().characters.actions.resetHpToMax('protagonist');
  for (const hurt of [false, true]) {
    useGameState.setState((draft) => {
      const member = draft.characters.byId.protagonist;
      member.stamina = stamina;
      if (hurt) member.hp = 1;
    });
    const html = renderToStaticMarkup(createElement(RegionMap));
    const tired = stamina <= 0;
    expect(html).toContain(`data-tired="${tired}"`);
    if (tired || hurt) {
      const icon = renderToStaticMarkup(
        createElement(GameIcon, { name: tired ? 'stamina' : 'health' }),
      );
      expect(html).toContain(`<span class="regionWarning">${icon}</span>`);
    } else expect(html).not.toContain('class="regionWarning"');
  }
});

it('shows camp choices only until the player starts resting', () => {
  const controller = new RegionController(
    snapshots.createRegionSimulation(useGameState.getState()),
    synchronizeRegion,
  );
  const idle = renderToStaticMarkup(
    createElement(CampPanel, { controller, camp: { type: 'idle' } }),
  );
  expect(idle).toContain('Rest (1 hour)');
  expect(idle).toContain('Rest (3 hours)');
  expect(idle).toContain('Pack up camp');
  const asleep = renderToStaticMarkup(
    createElement(CampPanel, {
      controller,
      camp: { type: 'sleep', until: new Date('2069-05-11T07:00:00').getTime() },
    }),
  );
  expect(asleep).toContain('07:00');
  expect(asleep).toContain('Stop resting');
  expect(asleep).not.toContain('Pack up camp');
});

it('offers a conversation with a group and entry at a place', () => {
  const sim = snapshots.createRegionSimulation(useGameState.getState());
  sim.pois.fixtureAggressiveGroup.discoveryState = 'revealed';
  sim.pois.fixtureHub.discoveryState = 'revealed';
  const controller = new RegionController(sim, synchronizeRegion);
  const prompt = (arrivedPoiId: string) =>
    renderToStaticMarkup(
      createElement(ArrivalPanel, {
        controller,
        live: { ...controller.hud.getState(), arrivedPoiId },
      }),
    );
  expect(prompt('fixtureAggressiveGroup')).toContain('Speak with this group?');
  expect(prompt('fixtureHub')).toContain('Enter this location?');
  expect(prompt('missing')).toBe('');
});

it.each([
  ['fixtureRegionWorkshop', 'Sealed workshop · Facility'],
  ['fixtureOpenSite', 'Tavern yard · Point of interest'],
  ['battlefield', 'Recent Battlefield · Resource site'],
])('renders a new %s from its template before the world sync', (templateId, label) => {
  const sim = snapshots.createRegionSimulation(useGameState.getState());
  const id = createRegionPlace(sim, {
    templateId,
    position: sim.partyPosition,
    discoveryState: 'revealed',
  });
  vi.spyOn(snapshots, 'createRegionSimulation').mockReturnValue(sim);
  expect(useGameState.getState().poiSlice.pois[id]).toBeUndefined();
  const html = renderToStaticMarkup(createElement(RegionMap));
  expect(html).toContain(`aria-label="${label}"`);
});

function showBattle(
  discoveryState: PoiDiscoveryState,
  first: PoiDiscoveryState,
  second: PoiDiscoveryState,
) {
  const state = useGameState.getState();
  const sim = snapshots.createRegionSimulation(state);
  const a = sim.pois.fixtureAggressiveGroup;
  const b = sim.pois.fixtureStealthGroup;
  a.discoveryState = first;
  b.discoveryState = second;
  a.position = { x: 590, y: 800 };
  b.position = { x: 610, y: 800 };
  startGroupBattles(
    sim.pois,
    sim.activeBattles,
    [battleContact('fixtureAggressiveGroup', 'fixtureStealthGroup')],
    sim.currentTime,
  );
  sim.activeBattles[0].discoveryState = discoveryState;
  state.world.actions.synchronizeRegion(sim);
}

it.each([
  ['hidden', 'revealed', 'hidden', ''],
  ['unknown', 'revealed', 'unknown', 'Battle'],
  ['revealed', 'hidden', 'unknown', 'Battle · Both parties unidentified'],
  [
    'revealed',
    'revealed',
    'unknown',
    'Battle · Aggressive test group · 3 fighters · Power 4.8\nUnidentified party',
  ],
  [
    'revealed',
    'hidden',
    'revealed',
    'Battle · Unidentified party\nConcealed scouts · 1 fighter · Power 1.6',
  ],
  [
    'revealed',
    'revealed',
    'revealed',
    'Battle · Aggressive test group · 3 fighters · Power 4.8\nConcealed scouts · 1 fighter · Power 1.6',
  ],
] as const)(
  'limits %s battle information on both screens for %s / %s parties',
  (discoveryState, first, second, label) => {
    showBattle(discoveryState, first, second);
    const map = renderToStaticMarkup(createElement(RegionMap));
    const overview = renderToStaticMarkup(createElement(StrategicMap));
    for (const html of [map, overview]) {
      const labels = Array.from(
        html.matchAll(/aria-label="(Battle(?: · [^"]*)?)"/g),
        (match) => match[1],
      );
      expect(labels).toEqual(label ? [label] : []);
      expect(html).not.toContain('fixtureStealthGroup');
      expect(html).not.toContain('fixtureAggressiveGroup');
      for (const name of ['Aggressive test group', 'Concealed scouts']) {
        if (!label.includes(name)) expect(html).not.toContain(name);
      }
      expect(html).not.toContain('The scouts step out of cover');
    }
    expect(map.match(/data-kind="battle"/g) ?? []).toHaveLength(label ? 1 : 0);
    expect(map).toContain('data-effect="smoke" data-source="battle" style="left:600px;top:450px"');
  },
);

it('projects every identified participant without revealing hidden groups or offering travel', () => {
  setFixtureRegionTime(new Date('2069-05-10T23:59:00').getTime());
  showBattle('revealed', 'revealed', 'hidden');
  const state = useGameState.getState();
  const sim = snapshots.createRegionSimulation(state);
  const [first, second] = sim.activeBattles[0].sides;
  sim.pois.fixtureCaravan.discoveryState = 'revealed';
  first.push(createParticipant('fixtureCaravan', sim.pois.fixtureCaravan));
  second.push(createParticipant('fixturePatrol', sim.pois.fixturePatrol));
  state.world.actions.synchronizeRegion(sim);

  const reopened = snapshots.createRegionSimulation(useGameState.getState());
  expect(reopened.activeBattles).toEqual(sim.activeBattles);
  const { medallions } = regionPoiPresentation(reopened);
  const freeIds = medallions.map(({ id }) => id);
  for (const { poiId } of sim.activeBattles[0].sides.flat()) {
    expect(freeIds).not.toContain(poiId);
  }
  const label =
    'Battle · Aggressive test group · 3 fighters · Power 4.8, Caravan · 1 fighter · Power 1.6\nPatrol · 2 fighters · Power 3.2';
  for (const screen of [RegionMap, StrategicMap]) {
    const html = renderToStaticMarkup(createElement(screen));
    expect(html).toContain(`aria-label="${label}"`);
    expect(html).not.toContain('Concealed scouts');
    expect(html).not.toContain('fixtureCaravan');
    expect(html).not.toContain('fixturePatrol');
  }

  markFixturePoiForRemoval('fixturePatrol');
  // Снимок пропускает помеченную группу сразу. Мир удаляет её при смене дня.
  const pending = snapshots.createRegionSimulation(useGameState.getState());
  expect(pending.activeBattles).toMatchObject([
    {
      sides: [first, [second[0]]],
      departed: [{ lost: 0 }],
      startedAt: sim.activeBattles[0].startedAt,
    },
  ]);
  expect(useGameState.getState().world.regions['0-0']?.activeBattles).toEqual(sim.activeBattles);
  state.world.actions.changeTime(1);
  expect(useGameState.getState().poiSlice.pois.fixturePatrol).toBeUndefined();
  expect(useGameState.getState().world.regions['0-0']?.activeBattles).toEqual(
    pending.activeBattles,
  );
});

it.each(['hidden', 'unknown'] as const)(
  'conceals a %s caravan even when a revealed guard is moving to help',
  (discoveryState) => {
    const state = useGameState.getState();
    const sim = snapshots.createRegionSimulation(state);
    const caravan = sim.pois.fixtureCaravan;
    caravan.discoveryState = discoveryState;
    // Эти две мобильные группы созданы стартовой расстановкой.
    caravan.group!.headcount = 999;
    const guard = sim.pois.fixturePatrol.group!;
    guard.longTermGoal = {
      type: 'escort',
      escortTargetId: 'fixtureCaravan',
      followDistance: 50,
    };
    expect(
      regionPoiPresentation(sim).medallions.find(({ id }) => id === 'fixturePatrol')?.hint,
    ).toBe('On escort duty');
    startGroupBattles(
      sim.pois,
      sim.activeBattles,
      [battleContact('fixtureAggressiveGroup', 'fixtureCaravan')],
      sim.currentTime,
    );
    const battle = sim.activeBattles[0];
    battle.discoveryState = 'revealed';
    sim.pois.fixtureAggressiveGroup.discoveryState = 'revealed';
    guard.awareness.maneuver = {
      type: 'assist',
      battleId: battleKey(battle),
      order: { type: 'escort', side: 1 },
    };
    const controller = new RegionController(sim, synchronizeRegion);
    const marker = controller.getRenderFrame().poiPositions.fixturePatrol;
    expect(marker).not.toHaveProperty('waypoint');
    expect(marker.velocity).toBeDefined();
    expect(marker.velocity).not.toEqual(battle.position);
    state.world.actions.synchronizeRegion(sim);
    for (const screen of [RegionMap, StrategicMap]) {
      const html = renderToStaticMarkup(createElement(screen));
      expect(html).toContain(
        'Battle · Aggressive test group · 3 fighters · Power 4.8\nUnidentified party',
      );
      expect(html).not.toMatch(/caravan|999 fighters/i);
      if (screen === RegionMap) expect(html).toContain('Moving to assist');
    }
  },
);

it.each([
  { width: 1598, height: 802 },
  { width: 800, height: 600 },
])('keeps both exits at their map coordinates under groups at $width × $height', (viewport) => {
  const sim = snapshots.createRegionSimulation(useGameState.getState());
  const transform = projection.createMapTransform(sim.size, viewport);
  vi.spyOn(projection, 'createMapTransform').mockReturnValue(transform);
  vi.spyOn(snapshots, 'createRegionSimulation').mockReturnValue(sim);
  const checkExits = () => {
    const map = renderToStaticMarkup(createElement(RegionMap));
    for (const exit of [VALLEY_SOUTH_GATE, VALLEY_EAST_GATE]) {
      const { x, y } = projection.worldToScreen(exit, transform);
      expect(map).toContain(`data-kind="exit" style="--x:${x}px;--y:${y}px"`);
    }
  };
  checkExits();
  sim.partyPosition = { ...VALLEY_EAST_GATE };
  sim.pois.fixtureCaravan.position = { ...VALLEY_SOUTH_GATE };
  sim.pois.fixtureCaravan.discoveryState = 'revealed';
  checkExits();
});

it('projects battle smoke and the diamond onto the same center after resizing the map', () => {
  showBattle('revealed', 'revealed', 'revealed');
  const transform = projection.createMapTransform(
    { width: 1600, height: 1600 },
    { width: 800, height: 600 },
  );
  vi.spyOn(projection, 'createMapTransform').mockReturnValue(transform);
  const map = renderToStaticMarkup(createElement(RegionMap));
  expect(map).toContain('data-effect="smoke" data-source="battle" style="left:300px;top:300px"');
  expect(map).toContain('data-kind="battle" data-discovery="revealed" style="--x:300px;--y:300px"');
});

it('renders active members, the real inventory, time controls and identified POI art', () => {
  const { inventory, party, characters } = useGameState.getState();
  const bag = inventory.containers.protagonist;
  const hero = characters.byId.protagonist;
  const html = renderToStaticMarkup(createElement(RegionMap));
  expect(html).toContain(`aria-label="Credits ${bag.money}"`);
  expect(html).toContain(`${hero.name} · ${hero.hp}/`);
  expect(html.match(/class="regionMember"/g)).toHaveLength(party.activeIds.length);
  expect(html).toContain('aria-label="Stealth"');
  expect(html).toContain('aria-label="Camp"');
  expect(html.match(/aria-label="Region exit"/g)).toHaveLength(2);
  expect(html).toContain('aria-keyshortcuts="I"');
  expect(html).toContain('aria-keyshortcuts="M"');
  expect(html).toContain('aria-label="The Red Boar · Service"');
  expect(html).toContain('aria-label="Base Entrance · Your base"');
  expect(html).not.toContain('<image ');
  expect(html).toContain('aria-label="Unidentified party"');
  expect(html).not.toContain('Concealed scouts');
  expect(html).not.toContain('Sealed workshop');
  expect(html).not.toContain('Overgrown cache');
  expect(html).not.toContain('gameRegionPanorama');
});

it('gives every static POI category a distinct corner badge', () => {
  const badges = POI_CATEGORIES.map((category) =>
    renderToStaticMarkup(createElement(PlaceArt, { category })),
  );
  for (const art of badges) expect(art).toContain('regionPlaceBadge');
  expect(new Set(badges).size).toBe(POI_CATEGORIES.length);
});

it('shares corner badges by category and keeps individual names in place labels', () => {
  const html = renderToStaticMarkup(createElement(RegionMap));
  const places = new Map(
    Array.from(
      html.matchAll(/class="regionPoiButton" aria-label="([^"]+)"[^>]*>(.*?)<\/button>/g),
      ([, name, art]) => [name, art],
    ),
  );
  const town = places.get('Harbor Town · Settlement');
  const facility = places.get('Relay Tower · Facility');
  const resources = places.get('Wrecked Car · Resource site');
  expect(town).toContain('regionPlaceBadge');
  expect(facility).toContain('regionPlaceBadge');
  expect(resources).toContain('regionPlaceBadge');
  expect(places.get('Dog Den · Lair')).toContain('regionPlaceBadge');
  expect(places.get('Forester&#x27;s Cabin · Dwelling')).toContain('regionPlaceBadge');
  expect(places.get('Tower Settlement · Settlement')).toBe(town);
  expect(places.get('Solar Array · Facility')).toBe(facility);
  expect(places.get('Farm · Facility')).toBe(facility);
  expect(places.get('Battlefield · Resource site')).toBe(resources);
  expect(places.get('Supply Cache · Resource site')).toBe(resources);
  expect(html).toContain('<span>Relay Tower</span><small>Facility</small>');
});

it('keeps the workshop category out of its unidentified art, tooltip and accessible name', () => {
  const html = renderToStaticMarkup(createElement(RegionMap));
  const unknown = renderToStaticMarkup(createElement(PlaceArt, {}));
  expect(unknown).not.toContain('regionPlaceBadge');
  expect(html).toContain('aria-label="Unidentified location" data-poi-id="fixtureRegionWorkshop"');
  expect(html).toContain(
    unknown +
      '</button><span class="regionLabel" aria-hidden="true"><span>Unidentified location</span></span>',
  );
});

it('derives relation, pace and maneuver from the live group without leaking them under a question mark', () => {
  const patrol = snapshots.createRegionSimulation(useGameState.getState()).pois.fixturePatrol;
  const marker = () =>
    regionPoiPresentation({ cellId: '0-0', pois: { patrol }, activeBattles: [], currentTime: 0 })
      .medallions[0];
  // В новой игре fixturePatrol — мобильная группа рейдеров.
  const group = patrol.group!;
  expect(marker()).toMatchObject({ faction: 'raiders', relation: 'enemy' });
  group.reputation = 80;
  expect(marker().relation).toBe('ally');
  group.reputation = 0;
  expect(marker().relation).toBe('neutral');
  group.awareness.observations[PLAYER_REGION_ACTOR_ID] = {
    ...scriptedDecision('aggressive'),
    priorityScore: 1,
    until: 1000,
    lastSeenAt: 0,
    lastKnownComposition: { headcount: 1, fighterPower: 1 },
    lastKnownPosition: { x: 500, y: 300 },
  };
  group.awareness.maneuver = {
    type: 'pursue',
    targetId: PLAYER_REGION_ACTOR_ID,
    task: 'moveToLastKnown',
  };
  expect(marker()).toMatchObject({ relation: 'enemy', maneuver: 'pursue', pace: 'run' });
  patrol.discoveryState = 'unknown';
  expect(marker()).toEqual({
    id: 'patrol',
    templateId: 'fixturePatrol',
    discoveryState: 'unknown',
  });
});

it('keeps the first arrow at the same radius for every pace', () => {
  for (const [pace, count] of [
    ['stealth', 1],
    ['slow', 1],
    ['normal', 2],
    ['run', 3],
  ] as const) {
    const arrows = renderToStaticMarkup(createElement(MotionArrows, { pace }));
    expect(arrows.match(/<path/g)).toHaveLength(count);
    expect(arrows).toContain('translate(31.6 0)');
  }
});

it('keeps the four-arc question mark and the player free of maneuver indicators', () => {
  const unknown = renderToStaticMarkup(createElement(GroupArt, {}));
  const player = renderToStaticMarkup(createElement(GroupArt, { faction: 'player' }));
  expect(unknown.match(/class="regionRim" d="([^"]+)"/)?.[1].match(/A/g)).toHaveLength(4);
  for (const art of [unknown, player]) {
    expect(art).not.toContain('data-maneuver');
    expect(art).not.toContain('regionSpike');
  }
});

it('keeps the same rim and four spikes mounted across maneuver changes for CSS transitions', () => {
  for (const maneuver of ['ordinary', 'pursue', 'flee'] as const) {
    const art = renderToStaticMarkup(createElement(GroupArt, { faction: 'raiders', maneuver }));
    expect(art).toContain(`data-maneuver="${maneuver}"`);
    expect(art).toContain('<circle class="regionRim"');
    expect(art.match(/class="regionSpike"/g)).toHaveLength(4);
  }
});
