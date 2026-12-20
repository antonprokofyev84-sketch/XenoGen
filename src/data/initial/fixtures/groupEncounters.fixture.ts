import { GROUP_BRIBE_MEMORY_MINUTES } from '@/data/region.rules';
import type { ActionDefinitionMap } from '@/types/action.types';
import type { FrameDefinitionMap } from '@/types/frame.types';
import type { InterceptorDefinitionMap } from '@/types/interceptor.types';
import { GROUP_DEFENDERS_BLOCK } from '@/types/narrativeBlock.types';

/** Одинаковые технические сцены пяти групп; Frame IDs остаются внутри каждого template. */
const templates = [
  'fixtureCaravan',
  'fixturePatrol',
  'fixtureAggressiveGroup',
  'fixtureCowardlyGroup',
  'fixtureStealthGroup',
];
export const GROUP_ENCOUNTER_FRAMES: FrameDefinitionMap = {};
export const GROUP_ENCOUNTER_ACTIONS: ActionDefinitionMap = {
  'fixture:groupQuietLeave': {
    label: 'Leave quietly',
    conditions: [{ type: 'groupAlerted', value: false }],
    result: { transition: { type: 'parentPoi' } },
  },
  'fixture:groupSpeak': {
    label: 'Speak openly',
    result: { effects: [{ type: 'noticePlayer' }], transition: { type: 'root' } },
  },
  'fixture:groupBribe': {
    label: 'Pay 10 to pass',
    cost: { money: 10 },
    result: {
      effects: [
        {
          type: 'setGroupReaction',
          poiId: '$currentPoi',
          reaction: 'neutral',
          memoryMinutes: GROUP_BRIBE_MEMORY_MINUTES,
        },
        { type: 'groupReprieve' },
      ],
      transition: { type: 'parentPoi' },
    },
  },
  'fixture:groupReprieve': {
    label: 'Ask for time to leave',
    result: { effects: [{ type: 'groupReprieve' }], transition: { type: 'parentPoi' } },
  },
  'fixture:groupEndTestBattle': {
    label: 'End test battle',
    result: { effects: [{ type: 'groupReprieve' }], transition: { type: 'parentPoi' } },
  },
};
export const GROUP_ENCOUNTER_INTERCEPTORS: InterceptorDefinitionMap = {};
export const groupEncounterInterceptorIds = (templateId: string) => [
  `${templateId}:observeEntry`,
  `${templateId}:attackEntry`,
];
for (const templateId of templates) {
  GROUP_ENCOUNTER_FRAMES[`${templateId}:observe`] = {
    npcDisplay: 'none',
    narrative: ['You watch the group before they notice your party.'],
    actionIds: ['fixture:groupQuietLeave', 'fixture:groupSpeak', `${templateId}:ambush`],
  };
  GROUP_ENCOUNTER_FRAMES[`${templateId}:attack`] = {
    npcDisplay: 'none',
    narrative: ['The group blocks your path and demands payment.'],
    actionIds: ['fixture:groupBribe', 'fixture:groupReprieve', `${templateId}:fight`],
  };
  GROUP_ENCOUNTER_FRAMES[`${templateId}:battle`] = {
    npcDisplay: 'none',
    narrative: [GROUP_DEFENDERS_BLOCK],
    actionIds: ['fixture:groupEndTestBattle'],
  };
  GROUP_ENCOUNTER_ACTIONS[`${templateId}:ambush`] = {
    label: 'Attack from ambush',
    conditions: [{ type: 'groupAlerted', value: false }],
    result: {
      effects: [{ type: 'startGroupBattle' }],
      transition: { type: 'frame', frameId: `${templateId}:battle` },
    },
  };
  GROUP_ENCOUNTER_ACTIONS[`${templateId}:fight`] = {
    label: 'Fight',
    result: {
      effects: [{ type: 'startGroupBattle' }],
      transition: { type: 'frame', frameId: `${templateId}:battle` },
    },
  };
  GROUP_ENCOUNTER_INTERCEPTORS[`${templateId}:observeEntry`] = {
    conditions: [{ type: 'groupAlerted', value: false }],
    result: { transition: { type: 'frame', frameId: `${templateId}:observe` } },
  };
  GROUP_ENCOUNTER_INTERCEPTORS[`${templateId}:attackEntry`] = {
    conditions: [
      { type: 'groupAlerted', value: true },
      { type: 'groupReaction', reaction: 'aggressive' },
      { type: 'groupIgnoringPlayer', value: false },
    ],
    result: { transition: { type: 'frame', frameId: `${templateId}:attack` } },
  };
}
