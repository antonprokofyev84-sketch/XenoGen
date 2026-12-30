import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FIXTURE_CELLS } from '@/data/initial/fixtures/cells.fixture';
import { FIXTURE_POI_TEMPLATES } from '@/data/initial/fixtures/poiTemplates.fixture';
import { VALLEY_EAST_GATE, VALLEY_SOUTH_GATE } from '@/data/initial/fixtures/regions.fixture';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { runPoiDayPass } from '@/systems/world/dayPass';
import { createInitialWorld } from '@/systems/world/initialWorldFactory';
import { markPoiForRemoval } from '@/systems/world/worldTree';
import type {
  GroupTemplateDefinition,
  InitialPoi,
  PoiDayPassRule,
  PoiTemplateMap,
} from '@/types/poiContent.types';
import type { RegionRuntimeMap } from '@/types/region.types';
import type { CellNode, MobilePoiInstance, NonCellPoiNode } from '@/types/worldNode.types';

const { fixtureDogDen, wildDogs: pack } = FIXTURE_POI_TEMPLATES;
const [denRule] = fixtureDogDen.onDayPass;
const [spawn] = denRule.effects;
const position = { x: 1040, y: 264 };
const midnight = new Date('2069-05-11T00:00:00').getTime();
const a = 'dynamic:0-0:1';
const b = 'dynamic:0-0:2';
const c = 'dynamic:0-0:3';

function valley({
  headcount = fixtureDogDen.population.headcount,
  maxGroups = fixtureDogDen.population.maxGroups,
  rule = { effects: [spawn] },
  group = pack,
  others = [],
}: {
  headcount?: number;
  maxGroups?: number;
  rule?: PoiDayPassRule;
  group?: GroupTemplateDefinition;
  others?: InitialPoi[];
} = {}) {
  const templates: PoiTemplateMap = {
    den: {
      ...fixtureDogDen,
      population: { ...fixtureDogDen.population, headcount, maxGroups },
      onDayPass: [rule],
    },
    wildDogs: group,
    guard: { ...pack, population: { headcount: 3 } },
    bridge: {},
  };
  const nodes = createInitialWorld(
    structuredClone(FIXTURE_CELLS),
    {
      '0-0': [
        { id: 'den', parentId: '0-0', templateId: 'den', regionPosition: position, details: {} },
        ...others,
      ],
    },
    templates,
  );
  const cell = nodes['0-0'] as CellNode;
  const regions: RegionRuntimeMap = {};
  let time = midnight;
  function night() {
    runPoiDayPass(nodes, templates, time, regions);
    time += 24 * 60 * 60_000;
  }
  const mobile = (id: string) => nodes[id] as NonCellPoiNode & MobilePoiInstance;
  // В подсчёт входят только логово и его группы с population.
  const counts = (...ids: string[]) =>
    ['den', ...ids].map((id) => (nodes[id] as NonCellPoiNode).population!.headcount);
  return { nodes, cell, regions, night, mobile, counts };
}

beforeEach(() => configureGameRng({ mode: 'seeded', seed: 8 }));
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Group dispatch at midnight', () => {
  it('runs the six nights of the den, including losses, a draw and one night below the minimum', () => {
    const { nodes, night, counts, mobile, cell, regions } = valley({ rule: denRule });
    night();
    expect(counts(a)).toEqual([7, 4]);
    expect(mobile(a)).toMatchObject({
      parentId: '0-0',
      rootCellId: '0-0',
      templateId: 'wildDogs',
      regionPosition: position,
      details: { discoveryState: 'hidden', lifetimeDaysLeft: null, faction: 'beasts' },
      group: {
        shelterId: 'den',
        longTermGoal: { type: 'patrol', anchor: { type: 'poi', poiId: 'den' }, radius: 200 },
      },
    });
    expect(mobile(a).regionPosition).not.toBe((nodes.den as NonCellPoiNode).regionPosition);
    expect(regions['0-0']).toMatchObject({
      nextDynamicPoiSequence: 2,
      lastSimulatedTime: midnight,
    });

    night();
    expect(cell.childPoiIds).toEqual(['den', a, b]);
    expect(counts(a, b)).toEqual([6, 4, 2]);
    mobile(a).population.headcount--;
    mobile(b).population.headcount--;
    night();
    expect(counts(a, b)).toEqual([6, 3, 2]);
    night();
    expect(counts(a, b)).toEqual([6, 4, 2]);
    night();
    expect(counts(a, b)).toEqual([7, 4, 2]);
    expect(regions['0-0']?.nextDynamicPoiSequence).toBe(3);
    night();
    expect(counts(a, b, c)).toEqual([6, 4, 2, 2]);
    expect(cell.childPoiIds).toEqual(['den', a, b, c]);
    expect(pack.movement).toMatchObject({ anchor: { type: 'source' } });
  });

  it('reserves one fighter per existing squad before choosing a size from the remainder', () => {
    const others = ['guard1', 'guard2'].map((id) => ({
      id,
      templateId: 'guard',
      parentId: '0-0',
      shelterId: 'den',
      regionPosition: position,
      details: {},
    }));
    const { night, counts, mobile } = valley({ others });
    for (const { id } of others) mobile(id).population.headcount--;
    // Первый бросок seed 5 близок к верхней границе. После двух замен доступно только три бойца.
    configureGameRng({ mode: 'seeded', seed: 5 });
    night();
    expect(counts('guard1', 'guard2', a)).toEqual([6, 3, 3, 3]);
    expect(mobile(a).population.maxHeadcount).toBe(3);
  });

  it.each([
    { headcount: 5, chance: 1, delta: 1 },
    { headcount: 6, chance: 1, delta: 1 },
    { headcount: 10, chance: 0, delta: 0 },
  ])(
    'skips dispatch at $headcount with chance $chance without consuming an ID or a size roll',
    ({ headcount, chance, delta }) => {
      const { cell, night, regions, counts } = valley({
        headcount,
        rule: {
          chance,
          effects: [spawn, { type: 'changeRegionParameter', cellParam: 'threat', delta: 1 }],
        },
      });
      const before = cell.details.regionParameters.threat;
      night();
      expect(counts()).toEqual([headcount + 1]);
      expect(regions['0-0']).toBeUndefined();
      expect(cell.childPoiIds).toEqual(['den']);
      expect(cell.details.regionParameters.threat).toBe(before + delta);
      const rng = createSeededRng(8);
      rng();
      expect(gameRng()).toBe(rng());
    },
  );

  it('counts hidden groups of other templates, keeps replenishing them and releases a slot on removal', () => {
    const { nodes, regions, night, mobile, counts } = valley({
      maxGroups: 1,
      rule: { chance: 1, effects: [spawn] },
      others: [
        {
          id: 'guard',
          templateId: 'guard',
          parentId: '0-0',
          shelterId: 'den',
          regionPosition: position,
          details: {},
        },
      ],
    });
    mobile('guard').population.headcount--;
    night();
    expect(counts('guard')).toEqual([10, 3]);
    const rng = createSeededRng(8);
    rng();
    expect(gameRng()).toBe(rng());
    markPoiForRemoval(nodes, 'guard', midnight);
    night();
    expect(mobile(a).group.shelterId).toBe('den');
    night();
    night();
    expect(regions['0-0']?.nextDynamicPoiSequence).toBe(2);
    expect(mobile(a).pendingRemoval).toBeUndefined();
    markPoiForRemoval(nodes, a, midnight);
    night();
    expect(mobile(b).group.shelterId).toBe('den');
  });

  it('uses the original cell level and waits until the next night to process the new group', () => {
    const { night, mobile, cell } = valley({
      maxGroups: 1,
      group: {
        ...pack,
        population: { maxHeadcount: 8, nightlyRecovery: 1 },
        details: { faction: 'raiders', lifetimeDaysLeft: 2 },
        onDayPass: [
          { effects: [{ type: 'changeRegionParameter', cellParam: 'threat', delta: 10 }] },
        ],
      },
      rule: { effects: [{ type: 'changeRegionParameter', cellParam: 'threat', delta: 1 }, spawn] },
    });
    cell.details.regionParameters.threat = 399;
    night();
    expect(mobile(a)).toMatchObject({
      population: { headcount: 2, maxHeadcount: 8 },
      regionLevelOverrides: { threat: 3 },
      details: { lifetimeDaysLeft: 2 },
    });
    expect(cell.details.regionParameters.threat).toBe(400);
    night();
    expect(mobile(a)).toMatchObject({
      population: { headcount: 4, maxHeadcount: 8 },
      regionLevelOverrides: { threat: 3 },
      details: { lifetimeDaysLeft: 1 },
    });
    expect(cell.details.regionParameters.threat).toBe(411);
  });

  it('orders a two-day patrol to the nearest exit only once and keeps its place at the base', () => {
    const { night, mobile, nodes } = valley({
      maxGroups: 1,
      group: { ...pack, details: { ...pack.details, lifetimeDaysLeft: 2 } },
    });
    night();
    night();
    expect(mobile(a).details.lifetimeDaysLeft).toBe(1);
    expect(mobile(a).group.longTermGoal.type).toBe('patrol');
    night();
    const route = {
      type: 'route',
      stops: [],
      finish: { type: 'point', position: VALLEY_EAST_GATE },
    };
    expect(mobile(a).details.lifetimeDaysLeft).toBeNull();
    expect(mobile(a).group.longTermGoal).toEqual(route);
    expect(mobile(a).pendingRemoval).toBeFalsy();
    mobile(a).regionPosition = { x: VALLEY_SOUTH_GATE.x, y: VALLEY_SOUTH_GATE.y - 20 };
    night();
    expect(mobile(a).group.longTermGoal).toEqual(route);
    expect(nodes[b]).toBeUndefined();
  });

  it('resolves source separately for two bases and detaches only the destroyed base’s patrol', () => {
    const { nodes, night, mobile, counts } = valley({
      maxGroups: 1,
      others: [
        {
          id: 'other',
          templateId: 'den',
          parentId: '0-0',
          regionPosition: { x: 50, y: 50 },
          details: {},
        },
      ],
    });
    configureGameRng({ mode: 'seeded', seed: 9 });
    night();
    expect(counts('other', a, b)).toEqual([9, 6, 2, 5]);
    expect(mobile(a).population.maxHeadcount).toBe(2);
    expect(mobile(b).population.maxHeadcount).toBe(5);
    markPoiForRemoval(nodes, 'den', midnight);
    expect(mobile(a).group.shelterId).toBeUndefined();
    expect(mobile(a).group.longTermGoal).toEqual({ type: 'wander' });
    expect(mobile(b).group).toMatchObject({
      shelterId: 'other',
      longTermGoal: { anchor: { type: 'poi', poiId: 'other' } },
    });
  });

  function bridgePatrol() {
    return valley({
      group: {
        ...pack,
        movement: { behavior: 'patrol', anchor: { type: 'poi', poiId: 'bridge' }, radius: 100 },
      },
      others: [
        {
          id: 'bridge',
          templateId: 'bridge',
          parentId: '0-0',
          regionPosition: { x: 100, y: 100 },
          details: {},
        },
      ],
    });
  }

  it('does not spend fighters on a route when its finish is gone', () => {
    const { nodes, night, regions, counts } = valley({
      group: {
        ...pack,
        movement: { behavior: 'route', stops: [], finish: { type: 'poi', poiId: 'bridge' } },
      },
      others: [
        {
          id: 'bridge',
          templateId: 'bridge',
          parentId: '0-0',
          regionPosition: { x: 100, y: 100 },
          details: {},
        },
      ],
    });
    markPoiForRemoval(nodes, 'bridge', midnight);
    night();
    expect(counts()).toEqual([11]);
    expect(regions['0-0']).toBeUndefined();
    expect(gameRng()).toBe(createSeededRng(8)());
  });

  it('skips dispatch if the patrol target has already disappeared', () => {
    const { nodes, night, regions, counts } = bridgePatrol();
    markPoiForRemoval(nodes, 'bridge', midnight);
    night();
    expect(counts()).toEqual([11]);
    expect(regions['0-0']).toBeUndefined();
    expect(gameRng()).toBe(createSeededRng(8)());
  });

  it('keeps a separate patrol anchor when the base is removed', () => {
    const { nodes, night, mobile } = bridgePatrol();
    night();
    markPoiForRemoval(nodes, 'den', midnight);
    expect(mobile(a).group.shelterId).toBeUndefined();
    expect(mobile(a).group.longTermGoal).toMatchObject({
      type: 'patrol',
      anchor: { type: 'poi', poiId: 'bridge' },
    });
  });
});
