import { expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import { FIXTURE_POI_TEMPLATES } from '@/data/initial/fixtures/poiTemplates.fixture';
import { GROUP_DEFENDERS_BLOCK } from '@/types/narrativeBlock.types';

import { validateInitialData } from './validateInitialData';

it.each(['fixtureCaravan', 'fixtureHub/visitor', 'wildDogs', 'battlefield'])(
  'requires the root Frame %s for placements, slots and generated POIs',
  (id) => {
    const bundle = createInitialDataBundle();
    const frames = { ...bundle.frames };
    delete frames[id];
    expect(validateInitialData({ ...bundle, frames })).toEqual([
      { path: 'FRAME_DEFINITIONS.' + id, message: expect.stringContaining('Frame') },
    ]);
  },
);

it('requires a static battlefield template even without a placement', () => {
  const bundle = createInitialDataBundle();
  const poiTemplates = { ...bundle.poiTemplates };
  delete poiTemplates.battlefield;
  const expected = { path: 'POI_TEMPLATES.battlefield', message: expect.any(String) };
  expect(validateInitialData({ ...bundle, poiTemplates })).toEqual([expected]);
  poiTemplates.battlefield = FIXTURE_POI_TEMPLATES.fixtureCaravan;
  expect(validateInitialData({ ...bundle, poiTemplates })).toEqual([expected]);
});

it('requires startGroupBattle on each result opening a defender narrative', () => {
  const bundle = createInitialDataBundle();
  const transition = { type: 'frame', frameId: 'fixtureCaravan:battle' } as const;
  const issues = validateInitialData({
    ...bundle,
    actions: {
      ...bundle.actions,
      'fixtureCaravan:ambush': { label: 'Ambush', result: { transition } },
      branch: {
        label: 'Join',
        check: {
          type: 'chance',
          chance: 0.5,
          onSuccess: { effects: [{ type: 'startGroupBattle' }], transition },
          onFail: [{ weight: 1, result: { transition } }],
        },
      },
    },
    interceptors: { ...bundle.interceptors, openBattle: { result: { transition } } },
  });
  expect(issues.map(({ path }) => path)).toEqual([
    'ACTION_DEFINITIONS.fixtureCaravan:ambush.result.effects',
    'ACTION_DEFINITIONS.branch.check.onFail[0].result.effects',
    'INTERCEPTOR_DEFINITIONS.openBattle.result.effects',
  ]);
  expect(issues.every(({ message }) => message.includes('startGroupBattle'))).toBe(true);
});

it('checks the defender block in the result itself, even without a transition', () => {
  const bundle = createInitialDataBundle();
  const narrative = [GROUP_DEFENDERS_BLOCK];
  const issues = validateInitialData({
    ...bundle,
    actions: {
      ...bundle.actions,
      show: { label: 'Show', result: { narrative } },
      fight: { label: 'Fight', result: { narrative, effects: [{ type: 'startGroupBattle' }] } },
    },
  });
  expect(issues).toEqual([
    {
      path: 'ACTION_DEFINITIONS.show.result.effects',
      message: expect.stringContaining('startGroupBattle'),
    },
  ]);
});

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
