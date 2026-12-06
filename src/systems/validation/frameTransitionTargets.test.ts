import { expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';

import { validateInitialData } from './validateInitialData';

it.each(['fixtureHub', 'fixtureHub/keeper'])(
  'rejects root %s as a frame target for Actions and Interceptors',
  (frameId) => {
    const bundle = createInitialDataBundle();
    const transition = { type: 'frame', frameId } as const;
    const issues = validateInitialData({
      ...bundle,
      actions: {
        ...bundle.actions,
        returnById: { label: 'Return', result: [{ weight: 1, result: { transition } }] },
      },
      interceptors: { ...bundle.interceptors, openRootById: { result: { transition } } },
    });
    expect(issues).toEqual([
      {
        path: 'ACTION_DEFINITIONS.returnById.result[0].result.transition.frameId',
        message: expect.stringContaining(frameId),
      },
      {
        path: 'INTERCEPTOR_DEFINITIONS.openRootById.result.transition.frameId',
        message: expect.stringContaining(frameId),
      },
    ]);
  },
);
