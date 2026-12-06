import { t } from '@/systems/text/i18n';
import type { ActionDefinitionMap } from '@/types/action.types';
import type { FrameDefinitionMap } from '@/types/frame.types';

export const CONTEXT_EXIT_FRAMES = {
  poiClosed: 'system:poiClosed',
  npcLeft: 'system:npcLeft',
  poiPendingRemoval: 'system:poiPendingRemoval',
} as const;

export const CONTEXT_EXIT_ACTIONS: ActionDefinitionMap = {
  'system:leavePoi': {
    label: t('interactionUi.leave'),
    result: { transition: { type: 'parentPoi' } },
  },
  'system:endUnavailableConversation': {
    label: t('interactionUi.endTalk'),
    result: { transition: { type: 'currentPoi' } },
  },
};

export const CONTEXT_EXIT_FRAME_DEFINITIONS: FrameDefinitionMap = {
  [CONTEXT_EXIT_FRAMES.poiClosed]: {
    npcDisplay: 'none',
    narrative: [t('interactionUi.poiClosed')],
    actionIds: ['system:leavePoi'],
  },
  [CONTEXT_EXIT_FRAMES.npcLeft]: {
    npcDisplay: 'none',
    narrative: [t('interactionUi.npcLeft')],
    actionIds: ['system:endUnavailableConversation'],
  },
  [CONTEXT_EXIT_FRAMES.poiPendingRemoval]: {
    npcDisplay: 'none',
    narrative: [t('interactionUi.poiPendingRemoval')],
    actionIds: ['system:leavePoi'],
  },
};
