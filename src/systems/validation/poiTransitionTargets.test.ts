import { expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import { validateInitialData } from '@/systems/validation/validateInitialData';

it.each([
  ['poi', '1-0'],
  ['poi', 'fixtureDecaySite'],
  ['relocateToPoi', '1-0'],
  ['relocateToPoi', 'fixtureDecaySite'],
] as const)('rejects %s to %s without a playable map', (type, poiId) => {
  const bundle = createInitialDataBundle();
  const issues = validateInitialData({
    ...bundle,
    actions: {
      ...bundle.actions,
      direct: { label: 'Move', result: { transition: { type, poiId } } },
    },
  });
  expect(issues).toEqual([
    {
      path: 'ACTION_DEFINITIONS.direct.result.transition.poiId',
      message: expect.stringContaining(poiId),
    },
  ]);
});

it('resolves an explicit region entrance against the destination map only', () => {
  const bundle = createInitialDataBundle();
  const entry = { x: 1540, y: 120 };
  const action = (cellId: string) => ({
    label: 'Move',
    result: { transition: { type: 'enterRegion' as const, cellId, entry } },
  });
  const result = validateInitialData({
    ...bundle,
    regionMaps: {
      ...bundle.regionMaps,
      '1-0': { size: { width: 1600, height: 1600 }, background: 'ruins.png', exits: [entry] },
    },
    poisByCell: {
      ...bundle.poisByCell,
      '1-0': bundle.poisByCell['1-0']?.map((poi) => ({
        ...poi,
        regionPosition: { x: 300, y: 400 },
      })),
    },
    actions: {
      ...bundle.actions,
      valid: action('1-0'),
      wrongMap: action('0-0'),
      wrongPoi: action('fixtureDecaySite'),
      missingGate: {
        label: 'Move',
        result: { transition: { type: 'relocateToPoi', poiId: '1-0' } },
      },
    },
  });
  expect(result.map((issue) => issue.path)).toEqual([
    'ACTION_DEFINITIONS.wrongMap.result.transition.entry',
    'ACTION_DEFINITIONS.wrongPoi.result.transition.cellId',
    'ACTION_DEFINITIONS.missingGate.result.transition.poiId',
  ]);
});

it.each(['poi', 'relocateToPoi'] as const)('validates explicit %s destinations', (type) => {
  const bundle = createInitialDataBundle();
  const missingTarget = { type, poiId: 'missingPoi' };

  const issues = validateInitialData({
    ...bundle,
    actions: {
      ...bundle.actions,
      direct: { label: 'Move', result: { transition: missingTarget } },
      checked: {
        label: 'Try to move',
        check: {
          type: 'chance',
          chance: 0.5,
          onSuccess: [{ weight: 1, result: { transition: missingTarget } }],
          onFail: { transition: { type, poiId: type === 'poi' ? '0-0' : 'fixtureHub' } },
        },
      },
      goToYard: {
        label: 'Go to the yard',
        result: { transition: { type, poiId: 'fixtureOpenSite' } },
      },
    },
  });

  expect(issues).toEqual([
    {
      path: 'ACTION_DEFINITIONS.direct.result.transition.poiId',
      message: expect.stringContaining(missingTarget.poiId),
    },
    {
      path: 'ACTION_DEFINITIONS.checked.check.onSuccess[0].result.transition.poiId',
      message: expect.stringContaining(missingTarget.poiId),
    },
  ]);
});
