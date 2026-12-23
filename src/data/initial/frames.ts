/**
 * Сцены, которые видит игрок при входе в POI, в разговоре и при переходах
 * между действиями. Например, battlefield задаёт заголовок и текст места битвы.
 * Его срок жизни и сложность обнаружения находятся в poiTemplates.ts.
 */
import { mergeDefinitionMaps } from '@/data/initial/mergeDefinitionMaps';
import type { FrameDefinition, FrameDefinitionMap } from '@/types/frame.types';

import { FIXTURE_FRAMES } from './fixtures/frames.fixture';
import { CONTEXT_EXIT_FRAME_DEFINITIONS } from './interactionExits';

/**
 * Ключ корневой сцены места совпадает с templateId. Для разговора добавляется
 * /slotId, для внутренней сцены — :framePath. Так все экземпляры одного шаблона
 * открывают один и тот же набор сцен.
 */
export const FRAME_DEFINITIONS: FrameDefinitionMap = mergeDefinitionMaps<FrameDefinition>(
  'FRAME_DEFINITIONS',
  FIXTURE_FRAMES,
  CONTEXT_EXIT_FRAME_DEFINITIONS,
  {
    battlefield: {
      title: 'Recent Battlefield',
      npcDisplay: 'none',
      narrative: [
        'Spent casings glint in the dirt. A trail of boot prints leads away from the dead.',
      ],
    },
  },
);
