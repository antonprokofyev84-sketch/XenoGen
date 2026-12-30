import { describe, expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import { validateInitialData } from '@/systems/validation/validateInitialData';
import type { ActionCondition } from '@/types/condition.types';
import type { Effect } from '@/types/gameEffect.types';

describe('Group encounter initial data', () => {
  it('accepts all encounter Frames, Interceptors and Actions', () => {
    expect(validateInitialData(createInitialDataBundle())).toEqual([]);
  });
  it('only allows leaveRegion during a group encounter on a map with exits', () => {
    const bundle = createInitialDataBundle();
    const actionId = 'fixture:groupSpeak';
    bundle.actions = {
      ...bundle.actions,
      [actionId]: { label: 'Send away', result: { effects: [{ type: 'leaveRegion' }] } },
    };
    expect(validateInitialData(bundle)).toEqual([]);
    const path = 'ACTION_DEFINITIONS.' + actionId;
    const hub = { ...bundle.poiTemplates.fixtureHub, actionIds: [actionId] };
    expect(
      validateInitialData({
        ...bundle,
        poiTemplates: { ...bundle.poiTemplates, fixtureHub: hub },
      }),
    ).toContainEqual({ path, message: expect.stringContaining('мобильной группы') });
    // В исходном наборе встречи происходят в долине.
    const valley = bundle.regionMaps['0-0']!;
    expect(
      validateInitialData({
        ...bundle,
        regionMaps: { ...bundle.regionMaps, '0-0': { ...valley, exits: [] } },
      }),
    ).toContainEqual({ path, message: expect.stringContaining('выход') });
  });
  it('checks the separate forceExit scene without mixing its Actions into the slot root', () => {
    const bundle = createInitialDataBundle();
    const slot = 'fixtureHub/keeper';
    const issues = validateInitialData({
      ...bundle,
      frames: {
        ...bundle.frames,
        [slot]: { actionIds: ['fixture:dailyRumor', 'fixture:provokeVisitor'] },
        [slot + ':forceExit']: { actionIds: ['fixture:dailyRumor', 'fixture:groupSpeak'] },
      },
    });
    expect(issues).toEqual([
      {
        path: 'ACTION_DEFINITIONS.fixture:groupSpeak',
        message: expect.stringContaining('мобильной группы'),
      },
    ]);
  });
  it('rejects a map attack and its follow-up inside a nested POI', () => {
    const bundle = createInitialDataBundle();
    const issues = validateInitialData({
      ...bundle,
      poiTemplates: {
        ...bundle.poiTemplates,
        fixtureOpenSite: {
          ...bundle.poiTemplates.fixtureOpenSite,
          actionIds: ['fixtureDogDen:fight'],
        },
      },
    });
    expect(issues.map(({ path }) => path)).toEqual([
      'ACTION_DEFINITIONS.fixtureDogDen:fight',
      'ACTION_DEFINITIONS.fixture:groupEndTestBattle',
    ]);
  });
  it.each([
    { type: 'groupAlerted', value: 1 },
    { type: 'groupIgnoringPlayer', value: 'yes' },
    { type: 'groupReaction', reaction: 'friendly' },
  ])('rejects malformed condition $type', (condition) => {
    const bundle = createInitialDataBundle();
    const issues = validateInitialData({
      ...bundle,
      actions: {
        ...bundle.actions,
        invalid: { label: 'Invalid', conditions: [condition as ActionCondition], result: {} },
      },
    });
    expect(issues).toContainEqual(
      expect.objectContaining({ path: 'ACTION_DEFINITIONS.invalid.conditions[0]' }),
    );
  });
  it.each([
    { type: 'setGroupReaction', poiId: '$currentPoi', reaction: 'friendly' },
    { type: 'setGroupReaction', poiId: 'fixturePatrol', reaction: 'neutral' },
  ])('rejects an invalid reaction or a non-current target: $poiId / $reaction', (effect) => {
    const bundle = createInitialDataBundle();
    const issues = validateInitialData({
      ...bundle,
      actions: {
        ...bundle.actions,
        invalid: { label: 'Invalid', result: { effects: [effect as Effect] } },
      },
    });
    expect(issues).toContainEqual(
      expect.objectContaining({ path: 'ACTION_DEFINITIONS.invalid.result.effects[0]' }),
    );
  });
  it('rejects a missing template faction even with a custom profile', () => {
    const bundle = createInitialDataBundle();
    const template = bundle.poiTemplates.fixtureAggressiveGroup;
    const issues = validateInitialData({
      ...bundle,
      poiTemplates: {
        ...bundle.poiTemplates,
        fixtureAggressiveGroup: { ...template, details: { ...template.details, faction: 'typo' } },
      },
    });
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: expect.stringContaining('fixtureAggressiveGroup.details.faction'),
      }),
    );
  });
  it.each(['action', 'interceptor', 'frame'] as const)(
    'checks group effects reached through %s on a generated battlefield',
    (source) => {
      const bundle = createInitialDataBundle();
      const battlefield = { ...bundle.poiTemplates.battlefield };
      if (source === 'action') battlefield.actionIds = ['fixture:groupSpeak'];
      if (source === 'interceptor')
        battlefield.interceptorIds = ['fixtureAggressiveGroup:observeEntry'];
      if (source === 'frame') {
        bundle.frames = {
          ...bundle.frames,
          battlefield: { ...bundle.frames.battlefield, actionIds: ['fixture:groupSpeak'] },
        };
      }
      const issues = validateInitialData({
        ...bundle,
        poiTemplates: { ...bundle.poiTemplates, battlefield },
      });
      expect(issues).toContainEqual(
        expect.objectContaining({
          path: 'ACTION_DEFINITIONS.fixture:groupSpeak',
          message: expect.stringContaining('мобильной группы'),
        }),
      );
    },
  );
  it.each(['action', 'interceptor', 'quest'] as const)(
    'checks the receiver of group effects reached through %s',
    (source) => {
      const bundle = createInitialDataBundle();
      const hub = { ...bundle.poiTemplates.fixtureHub };
      if (source === 'action') hub.actionIds = ['fixture:groupSpeak'];
      if (source === 'interceptor') hub.interceptorIds = ['fixtureAggressiveGroup:observeEntry'];
      if (source === 'quest')
        bundle.quests = {
          ...bundle.quests,
          invalid: {
            name: 'Quest',
            description: 'Quest',
            stages: { initialStage: { actionIdsByTarget: { fixtureHub: ['fixture:groupSpeak'] } } },
          },
        };
      const issues = validateInitialData({
        ...bundle,
        poiTemplates: { ...bundle.poiTemplates, fixtureHub: hub },
      });
      expect(issues).toContainEqual(
        expect.objectContaining({
          path: 'ACTION_DEFINITIONS.fixture:groupSpeak',
          message: expect.stringContaining('мобильной группы'),
        }),
      );
    },
  );
  it.each([
    { type: 'groupReprieve' },
    { type: 'startGroupBattle' },
    { type: 'noticePlayer' },
    { type: 'leaveRegion' },
    { type: 'setGroupReaction', poiId: '$currentPoi', reaction: 'neutral' },
  ] as const)('rejects $type outside an encounter timer context', (effect) => {
    const bundle = createInitialDataBundle();
    const issues = validateInitialData({
      ...bundle,
      quests: {
        ...bundle.quests,
        timed: {
          name: 'Timer',
          description: 'Timer',
          stages: { initialStage: {} },
          // @ts-expect-error Проверяем внешние данные с эффектом встречи в таймере.
          timeLimit: { days: 1, showInJournal: false, onExpire: [effect] },
        },
      },
    });
    expect(issues).toContainEqual(
      expect.objectContaining({ path: 'QUEST_DEFINITIONS.timed.timeLimit.onExpire[0]' }),
    );
  });
});
