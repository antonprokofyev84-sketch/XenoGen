import { describe, expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import { validateInitialData } from '@/systems/validation/validateInitialData';
import type { PoiDayPassRule } from '@/types/poiContent.types';

const effect = { type: 'changeRegionParameter', cellParam: 'contamination', delta: 1 };
const level = { type: 'regionLevel', param: 'threat' };
const path = 'POI_TEMPLATES.fixtureDecaySite.onDayPass';

function issuesFor(onDayPass: unknown) {
  const bundle = createInitialDataBundle();
  const fixtureDecaySite = {
    ...bundle.poiTemplates.fixtureDecaySite,
    // Проверяем входные данные до проверки структуры правил.
    onDayPass: onDayPass as PoiDayPassRule[],
  };
  return validateInitialData({
    ...bundle,
    poiTemplates: { ...bundle.poiTemplates, fixtureDecaySite },
  });
}

describe('Day rule authoring', () => {
  it('accepts multiple effects and optional conditions and chances', () => {
    expect(
      issuesFor([
        { effects: [effect] },
        {
          conditions: [{ ...level, min: 0, max: 9 }],
          chance: 0,
          effects: [effect, { ...effect, min: 1.5, max: 999, delta: -0.5 }],
        },
      ]),
    ).toEqual([]);
  });

  it.each([
    [effect, 'effects'],
    [{ effects: [] }, 'effects'],
    [{ effects: [effect], chance: 1.1 }, 'chance'],
    [{ effects: [effect], chance: NaN }, 'chance'],
    [{ effects: [{ ...effect, chance: 0.3 }] }, 'effects[0].chance'],
    [{ effects: [{ ...effect, delta: Infinity }] }, 'effects[0].delta'],
    [{ effects: [{ ...effect, cellParam: 'heat' }] }, 'effects[0]'],
    [{ effects: [{ ...effect, min: -1 }] }, 'effects[0].min'],
    [{ effects: [{ ...effect, max: 1000 }] }, 'effects[0].max'],
    [{ effects: [{ ...effect, min: 5, max: 4 }] }, 'effects[0]'],
    [{ effects: [effect], conditions: [{ ...level, param: 'heat' }] }, 'conditions[0]'],
    [{ effects: [effect], conditions: [{ ...level, max: 10 }] }, 'conditions[0].max'],
    [{ effects: [effect], conditions: [{ ...level, exact: 1.5 }] }, 'conditions[0].exact'],
  ])('reports %j at its nested path', (rule, field) => {
    expect(issuesFor([{ effects: [effect] }, rule])).toContainEqual({
      path: `${path}[1].${field}`,
      message: expect.any(String),
    });
  });

  it('rejects conditions and effects outside the POI day context', () => {
    const issues = issuesFor([
      {
        conditions: [level, { type: 'groupAlerted', value: true }],
        effects: [effect, { type: 'modifyTension', delta: 1 }, { type: 'addMoney', amount: 1 }],
      },
    ]);
    expect(issues.map((issue) => issue.path)).toEqual([
      `${path}[0].conditions[1]`,
      `${path}[0].effects[1]`,
      `${path}[0].effects[2]`,
    ]);
  });
});
