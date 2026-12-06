import { mergeDefinitionMaps } from '@/data/initial/mergeDefinitionMaps';
import type { ActionDefinitionMap } from '@/types/action.types';

import { FIXTURE_ACTIONS } from './fixtures/actions.fixture';
import { CONTEXT_EXIT_ACTIONS } from './interactionExits';

/**
 * Плоский реестр Action definitions.
 *
 * `ActionId` является ключом реестра, поэтому поле `id` внутри Action не
 * хранится. Один Action может использоваться в нескольких Frames.
 */
export const ACTION_DEFINITIONS: ActionDefinitionMap = mergeDefinitionMaps(
  'ACTION_DEFINITIONS',
  FIXTURE_ACTIONS,
  CONTEXT_EXIT_ACTIONS,
);
