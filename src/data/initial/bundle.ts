import { ENEMY_TEMPLATES_DB } from '@/data/enemy.templates';
import { FACTION_RELATIONS } from '@/data/initial/factionRelations';
import { FACTION_DEFINITIONS } from '@/data/initial/factions';
import { GROUP_ARCHETYPE_PROFILES } from '@/data/initial/groupArchetypes';
import { REACTION_PROFILES } from '@/data/initial/reactionProfiles';
import { ITEMS_TEMPLATES_DB } from '@/data/items.templates';
import type { InitialDataBundle, ReferenceIdSets } from '@/systems/validation/validateInitialData';

import { ACTION_DEFINITIONS } from './actions';
import { INITIAL_CELLS, START_CELL_ID } from './cells';
import { FRAME_DEFINITIONS } from './frames';
import { INTERCEPTOR_DEFINITIONS } from './interceptors';
import { NPC_DEFINITIONS } from './npcs';
import { POI_TEMPLATES } from './poiTemplates';
import { INITIAL_POIS_BY_CELL } from './pois';
import { QUEST_DEFINITIONS } from './quests';
import { REGION_MAP_DEFINITIONS } from './regions';

/**
 * Собирает определения контента и начальное состояние мира для валидатора.
 *
 * Предметы и типы врагов передаются множествами ID; фракции и профили реакции —
 * definitions, чтобы валидатор проверял их параметры и связи.
 */
export function createReferenceIdSets(): ReferenceIdSets {
  return {
    itemIds: new Set(Object.keys(ITEMS_TEMPLATES_DB)),
    enemyTypeIds: new Set(Object.keys(ENEMY_TEMPLATES_DB)),
  };
}

export function createInitialDataBundle(): InitialDataBundle {
  return {
    cells: INITIAL_CELLS,
    startCellId: START_CELL_ID,
    regionMaps: REGION_MAP_DEFINITIONS,
    factions: FACTION_DEFINITIONS,
    factionRelations: FACTION_RELATIONS,
    reactionProfiles: REACTION_PROFILES,
    groupArchetypes: GROUP_ARCHETYPE_PROFILES,
    poisByCell: INITIAL_POIS_BY_CELL,
    poiTemplates: POI_TEMPLATES,
    npcs: NPC_DEFINITIONS,
    frames: FRAME_DEFINITIONS,
    actions: ACTION_DEFINITIONS,
    interceptors: INTERCEPTOR_DEFINITIONS,
    quests: QUEST_DEFINITIONS,
    references: createReferenceIdSets(),
  };
}
