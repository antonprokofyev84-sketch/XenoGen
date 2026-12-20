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
          onFail: { transition: { type, poiId: '0-0' } },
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
