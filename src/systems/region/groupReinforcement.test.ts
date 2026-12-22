import { afterEach, describe, expect, it } from 'vitest';

import { FIXTURE_CELLS } from '@/data/initial/fixtures/cells.fixture';
import { FIXTURE_POI_TEMPLATES } from '@/data/initial/fixtures/poiTemplates.fixture';
import { planReinforcements } from '@/systems/region/groupReinforcement';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { runPoiDayPass } from '@/systems/world/dayPass';
import { createInitialWorld } from '@/systems/world/initialWorldFactory';
import { markPoiForRemoval } from '@/systems/world/worldTree';
import type { InitialPoi, PoiPopulationDefinition, PoiTemplateMap } from '@/types/poiContent.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';
import { isNonCellNode } from '@/types/worldNode.types';

function group(id: string, shelterId?: string, templateId = 'pack'): InitialPoi {
  return {
    id,
    templateId,
    parentId: '0-0',
    shelterId,
    regionPosition: { x: 1400, y: 1200 },
    details: { discoveryState: 'hidden' },
  };
}

function district(
  headcount: number,
  placements: InitialPoi[],
  overrides: Partial<PoiPopulationDefinition> = {},
) {
  const pack = FIXTURE_POI_TEMPLATES.fixtureAggressiveGroup;
  const templates: PoiTemplateMap = {
    den: {
      population: { headcount, maxHeadcount: 15, minGarrison: 5, nightlyRecovery: 1, ...overrides },
    },
    pack: { ...pack, population: { headcount: 2, maxHeadcount: 5 } },
    mutant: { ...pack, population: { headcount: 4, maxHeadcount: 5, nightlyRecovery: 1 } },
    full: { ...pack, population: { headcount: 5 } },
  };
  const districtPois = [
    ...placements,
    {
      id: 'den',
      parentId: '0-0',
      templateId: 'den',
      regionPosition: { x: 30, y: 30 },
      details: {},
    },
  ];
  const nodes = createInitialWorld(
    structuredClone(FIXTURE_CELLS),
    { '0-0': districtPois },
    templates,
  );
  // Все размещённые в тесте POI имеют шаблон с population.
  const population = (id: string) => (nodes[id] as NonCellPoiNode).population!;
  const counts = (...ids: string[]) => ids.map((id) => population(id).headcount);
  const nextDay = () => runPoiDayPass(nodes, templates, 0, {});
  return { nodes, templates, population, counts, nextDay };
}

afterEach(() => configureGameRng({ mode: 'random' }));

describe('Nightly POI population', () => {
  it('uses the original garrison and only spends new recruits on a later night', () => {
    const { counts, nextDay } = district(4, [group('a', 'den')]);
    configureGameRng({ mode: 'seeded', seed: 1 });
    nextDay();
    expect(counts('den', 'a')).toEqual([5, 2]);
    nextDay();
    expect(counts('den', 'a')).toEqual([6, 2]);
    nextDay();
    expect(counts('den', 'a')).toEqual([6, 3]);
    expect(gameRng()).toBe(createSeededRng(1)());
  });

  it('applies both sources at 4/5 and keeps 6/5 without spending again', () => {
    const { population, counts, nextDay } = district(10, [
      group('linked', 'den', 'mutant'),
      group('independent', undefined, 'mutant'),
      group('wanderer'),
    ]);
    nextDay();
    expect(population('linked')).toEqual({ headcount: 6, maxHeadcount: 5 });
    expect(counts('den', 'independent', 'wanderer')).toEqual([10, 5, 2]);
    nextDay();
    expect(counts('den', 'linked', 'independent', 'wanderer')).toEqual([11, 6, 5, 2]);
  });

  it('uses the full recovery amount below the threshold and does not clamp it', () => {
    const { counts, nextDay } = district(14, [], { nightlyRecovery: 3 });
    nextDay();
    nextDay();
    expect(counts('den')).toEqual([17]);
  });

  it('counts hidden and full groups and reserves only the remainder after transfers', () => {
    const { nodes, templates, counts, nextDay } = district(10, [
      group('a', 'den'),
      group('b', 'den'),
      group('c', 'den', 'full'),
    ]);
    configureGameRng({ mode: 'seeded', seed: 3 });
    const initial = Object.values(nodes).filter(isNonCellNode);
    const { bases } = planReinforcements(initial, templates, {});
    expect([...bases.keys()]).toEqual(['den']);
    expect(bases.get('den')).toMatchObject({ liveGroups: 3, available: 3 });
    expect(counts('den', 'a', 'b', 'c')).toEqual([10, 2, 2, 5]);
    nextDay();
    expect(counts('den', 'a', 'b', 'c')).toEqual([9, 3, 3, 5]);
    expect(gameRng()).toBe(createSeededRng(3)());
  });

  it('keeps the reserves of two bases of the same template separate', () => {
    const { counts, population, nextDay } = district(8, [
      group('a', 'den'),
      group('b', 'other'),
      {
        id: 'other',
        templateId: 'den',
        parentId: '0-0',
        regionPosition: { x: 1200, y: 1200 },
        details: {},
      },
    ]);
    population('other').headcount = 5;
    nextDay();
    expect(counts('den', 'a', 'other', 'b')).toEqual([8, 3, 6, 2]);
  });

  it('draws distinct recipients without replacement only when short', () => {
    const outcomes: string[] = [];
    // По одному seed на каждую из 3 × 2 равновероятных пар индексов при выборе без возврата.
    for (const seed of [7, 8, 1, 10, 2, 5]) {
      const { counts, nextDay } = district(7, [
        group('a', 'den'),
        group('b', 'den'),
        group('c', 'den'),
      ]);
      configureGameRng({ mode: 'seeded', seed });
      nextDay();
      const packs = counts('a', 'b', 'c');
      outcomes.push(packs.join(''));
      expect([...packs].sort()).toEqual([2, 3, 3]);
      expect(counts('den')).toEqual([6]);
      const reference = createSeededRng(seed);
      reference();
      reference();
      expect(gameRng()).toBe(reference());
    }
    // Каждую пару отрядов можно выбрать в двух порядках.
    expect(outcomes.sort()).toEqual(['233', '233', '323', '323', '332', '332']);
  });

  it('marks a depleted base for removal after distributing its last fighter', () => {
    const { nodes, counts, nextDay } = district(1, [group('a', 'den')], {
      minGarrison: 0,
      nightlyRecovery: 0,
    });
    nextDay();
    expect(counts('den', 'a')).toEqual([0, 3]);
    expect(nodes.den).toMatchObject({ pendingRemoval: true });
    expect((nodes.a as NonCellPoiNode).group).not.toHaveProperty('shelterId');
    nextDay();
    expect(counts('den', 'a')).toEqual([0, 3]);
  });

  it('ignores a removed group and a removed base, preserving independent recovery', () => {
    const { nodes, counts, population, nextDay } = district(10, [
      group('a', 'den', 'mutant'),
      group('b', 'den', 'mutant'),
    ]);
    markPoiForRemoval(nodes, 'a', 0);
    nextDay();
    expect(counts('den', 'a', 'b')).toEqual([10, 4, 6]);
    population('b').headcount = 3;
    markPoiForRemoval(nodes, 'den', 0);
    expect((nodes.b as NonCellPoiNode).group).not.toHaveProperty('shelterId');
    nextDay();
    expect(counts('den', 'a', 'b')).toEqual([10, 4, 4]);
  });
});
