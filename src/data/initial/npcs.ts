import type { NpcDefinitionMap } from '@/types/npcContent.types';

import { FIXTURE_NPCS } from './fixtures/npcs.fixture';

/**
 * Определения NPC и начальные значения отношений с игроком.
 *
 * Defaults:
 * - `faction` обязательна; NPC вне сюжетных фракций — `independents`
 * - `affection` отсутствует → 0
 * - `timesMet` отсутствует → 0
 * - `actionIds` / `interceptorIds` отсутствуют → персональных записей нет
 */
export const NPC_DEFINITIONS: NpcDefinitionMap = { ...FIXTURE_NPCS };
