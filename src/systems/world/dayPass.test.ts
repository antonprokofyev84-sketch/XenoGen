/**
 * Проверяет порядок дневных эффектов POI на границе смены уровня региона.
 * Условие места читает его итоговый уровень, порог эффекта — исходный параметр
 * клетки. Также проверяем последний день скрытого места и пропуск уже удаляемых.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { FIXTURE_CELLS } from '@/data/initial/fixtures/cells.fixture';
import { FIXTURE_POI_TEMPLATES } from '@/data/initial/fixtures/poiTemplates.fixture';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { runPoiDayPass } from '@/systems/world/dayPass';
import { createInitialWorld } from '@/systems/world/initialWorldFactory';
import { markPoiForRemoval } from '@/systems/world/worldTree';
import type { DayPassEffect } from '@/types/gameEffect.types';
import type { PoiTemplateDefinition, PoiTemplateMap } from '@/types/poiContent.types';
import type { CellNode, NonCellPoiNode } from '@/types/worldNode.types';

const pollution: DayPassEffect = {
  type: 'changeRegionParameter',
  cellParam: 'contamination',
  delta: 10,
  max: 400,
};
const danger: DayPassEffect = { type: 'changeRegionParameter', cellParam: 'threat', delta: 1 };

function district(templates: PoiTemplateMap, contamination = 399) {
  const placements = Object.keys(templates).map((id) => ({
    id,
    parentId: '0-0',
    templateId: id,
    details: { discoveryState: 'hidden' as const },
  }));
  const nodes = createInitialWorld(
    structuredClone(FIXTURE_CELLS),
    { '0-0': placements },
    templates,
  );
  const values = (nodes['0-0'] as CellNode).details.regionParameters;
  values.contamination = contamination;
  const nextDay = () => runPoiDayPass(nodes, templates, 0, {});
  return { nodes, values, nextDay };
}

afterEach(() => configureGameRng({ mode: 'random' }));

describe('POI day rules', () => {
  it.each([
    [399, 409],
    [400, 410],
    [401, 401],
  ])('tests the inclusive threshold before applying +10 at %i', (start, expected) => {
    const world = district({ factory: { onDayPass: [{ effects: [pollution] }] } }, start);
    world.nextDay();
    expect(world.values.contamination).toBe(expected);
  });

  it.each([true, false])(
    'uses one initial state across POIs and rules (factory first: %s)',
    (first) => {
      const factory = { onDayPass: [{ effects: [pollution] }] };
      const dump: PoiTemplateDefinition = {
        onDayPass: [
          {
            conditions: [{ type: 'regionLevel', param: 'contamination', max: 3 }],
            effects: [danger, { ...pollution, delta: -5 }],
          },
          { effects: [{ ...pollution, min: 400, max: 999, delta: 100 }] },
        ],
      };
      const { values, nextDay } = district(first ? { factory, dump } : { dump, factory });
      nextDay();
      expect(values).toMatchObject({ contamination: 404, threat: 151 });
      nextDay();
      expect(values).toMatchObject({ contamination: 504, threat: 151 });
    },
  );

  it('uses the owner’s final levels for all conditions and the raw cell for effect thresholds', () => {
    const { nodes, values, nextDay } = district({
      site: {
        regionLevelModifiers: { contamination: 2 },
        regionLevelOverrides: { techLevel: 6, threat: 8 },
        onDayPass: [
          {
            conditions: [
              { type: 'regionLevel', param: 'contamination', exact: 5 },
              { type: 'regionLevel', param: 'techLevel', min: 6 },
              { type: 'regionLevel', param: 'threat', max: 1 },
            ],
            effects: [pollution],
          },
        ],
      },
    });
    (nodes.site as NonCellPoiNode).regionLevelOverrides = { threat: 1 };
    nextDay();
    expect(values.contamination).toBe(409);
  });

  it.each([0, 0.5, 1])('rolls once for the entire block with chance %s', (chance) => {
    const seed = 7;
    configureGameRng({ mode: 'seeded', seed });
    const expected = createSeededRng(seed);
    const succeeds = expected() < chance;
    const { values, nextDay } = district({
      factory: {
        onDayPass: [
          {
            conditions: [{ type: 'regionLevel', param: 'threat', min: 2 }],
            chance: 1,
            effects: [danger],
          },
          { chance, effects: [pollution, danger] },
          { effects: [danger] },
        ],
      },
    });
    nextDay();
    expect(values.contamination).toBe(succeeds ? 409 : 399);
    expect(values.threat).toBe(succeeds ? 152 : 151);
    expect(gameRng()).toBe(expected());
  });

  it.each([1, 7])(
    'uses the decay site’s single 30% roll at the upper threshold (seed %i)',
    (seed) => {
      configureGameRng({ mode: 'seeded', seed });
      const expected = createSeededRng(seed);
      const { values, nextDay } = district({ decay: FIXTURE_POI_TEMPLATES.fixtureDecaySite }, 700);
      nextDay();
      expect(values.contamination).toBe(expected() < 0.3 ? 701 : 700);
      expect(gameRng()).toBe(expected());
    },
  );

  it('skips marked sites and runs a hidden site on its last day without rolling', () => {
    configureGameRng({ mode: 'seeded', seed: 1 });
    const { nodes, values, nextDay } = district({
      closed: { onDayPass: [{ chance: 1, effects: [danger] }] },
      temporary: { details: { lifetimeDaysLeft: 1 }, onDayPass: [{ effects: [pollution] }] },
    });
    markPoiForRemoval(nodes, 'closed', 0);
    nextDay();
    expect(nodes.temporary).toMatchObject({ pendingRemoval: true });
    expect(values).toMatchObject({ contamination: 409, threat: 150 });
    expect(gameRng()).toBe(createSeededRng(1)());
  });

  it('applies fractional deltas and limits the result only to the global scale', () => {
    const { values, nextDay } = district(
      {
        site: {
          onDayPass: [
            {
              effects: [
                { ...pollution, delta: -10, min: 5 },
                { ...danger, delta: 1000 },
                { ...danger, cellParam: 'prosperity', delta: 0.5 },
              ],
            },
          ],
        },
      },
      5,
    );
    nextDay();
    expect(values).toMatchObject({ contamination: 0, threat: 999, prosperity: 350.5 });
  });
});
