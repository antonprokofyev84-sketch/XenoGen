import wildDogsBackground from '@/assets/backgrounds/encounters/wild-dogs.png';
import { GROUP_BRIBE_MEMORY_MINUTES } from '@/data/region.rules';
import type { ActionDefinitionMap, ActionResult } from '@/types/action.types';
import type { FrameDefinitionMap } from '@/types/frame.types';
import type { InterceptorDefinitionMap } from '@/types/interceptor.types';
import { GROUP_DEFENDERS_BLOCK } from '@/types/narrativeBlock.types';

const humanGroups = [
  'fixtureCaravan',
  'fixturePatrol',
  'fixtureAggressiveGroup',
  'fixtureCowardlyGroup',
  'fixtureStealthGroup',
];

const leaveWithReprieve: ActionResult = {
  effects: [{ type: 'groupReprieve' }],
  transition: { type: 'parentPoi' },
};

export const GROUP_ENCOUNTER_FRAMES: FrameDefinitionMap = {
  wildDogs: {
    title: 'Wild Dogs',
    background: wildDogsBackground,
    npcDisplay: 'none',
    narrative: ['The dogs stand still, watching your next move.'],
  },
  'wildDogs:observe': {
    npcDisplay: 'none',
    narrative: ['The pack is following a scent in the grass. The dogs haven’t spotted you yet.'],
    actionIds: ['fixture:groupQuietLeave', 'wildDogs:ambush'],
  },
  'wildDogs:attack': {
    npcDisplay: 'none',
    narrative: ['A low snarl cuts through the grass. The pack closes in.'],
    actionIds: ['wildDogs:fight', 'wildDogs:backAway'],
  },
};
export const GROUP_ENCOUNTER_ACTIONS: ActionDefinitionMap = {
  'wildDogs:backAway': {
    label: 'Back away slowly',
    result: leaveWithReprieve,
  },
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
    result: leaveWithReprieve,
  },
  'fixture:groupEndTestBattle': {
    label: 'End test battle',
    result: leaveWithReprieve,
  },
};
export const GROUP_ENCOUNTER_INTERCEPTORS: InterceptorDefinitionMap = {};
export const groupEncounterInterceptorIds = (templateId: string) => [
  `${templateId}:observeEntry`,
  `${templateId}:attackEntry`,
];
for (const templateId of humanGroups) {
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
}

/** Засада и открытое нападение ведут в одну сцену с одинаковым составом обороны. */
function defineBattle(templateId: string, label: string): ActionResult {
  const frameId = `${templateId}:battle`;
  const result: ActionResult = {
    effects: [{ type: 'startGroupBattle' }],
    transition: { type: 'frame', frameId },
  };
  GROUP_ENCOUNTER_FRAMES[frameId] = {
    npcDisplay: 'none',
    narrative: [GROUP_DEFENDERS_BLOCK],
    actionIds: ['fixture:groupEndTestBattle'],
  };
  GROUP_ENCOUNTER_ACTIONS[`${templateId}:fight`] = { label, result };
  return result;
}

defineBattle('fixtureDogDen', 'Attack the den');
for (const templateId of [...humanGroups, 'wildDogs']) {
  const battle = defineBattle(templateId, 'Fight');
  GROUP_ENCOUNTER_ACTIONS[`${templateId}:ambush`] = {
    label: 'Attack from ambush',
    conditions: [{ type: 'groupAlerted', value: false }],
    result: battle,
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
