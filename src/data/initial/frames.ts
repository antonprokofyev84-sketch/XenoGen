import { mergeDefinitionMaps } from '@/data/initial/mergeDefinitionMaps';
import type { FrameDefinitionMap } from '@/types/frame.types';

import { FIXTURE_FRAMES } from './fixtures/frames.fixture';
import { CONTEXT_EXIT_FRAME_DEFINITIONS } from './interactionExits';

/**
 * Плоский реестр Frame definitions.
 *
 * Контрактом является единый итоговый реестр; группировать definitions по POI,
 * encounters и quests можно в отдельных файлах и объединять здесь.
 *
 * Грамматика `FrameId`:
 *
 * ```text
 * POI context  = templateId
 * slot context = templateId/slotId
 * root Frame   = contextId
 * другой Frame = contextId:framePath
 * ```
 */
export const FRAME_DEFINITIONS: FrameDefinitionMap = mergeDefinitionMaps(
  'FRAME_DEFINITIONS',
  FIXTURE_FRAMES,
  CONTEXT_EXIT_FRAME_DEFINITIONS,
);
