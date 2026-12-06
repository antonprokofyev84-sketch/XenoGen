import { ENEMY_TEMPLATES_DB } from '@/data/enemy.templates';
import { INITIAL_FACTION_REPUTATION } from '@/data/initial/factions';
import { ITEMS_TEMPLATES_DB } from '@/data/items.templates';
import type { InitialDataBundle, ReferenceIdSets } from '@/systems/validation/validateInitialData';

import { ACTION_DEFINITIONS } from './actions';
import { INITIAL_CELLS } from './cells';
import { FRAME_DEFINITIONS } from './frames';
import { INTERCEPTOR_DEFINITIONS } from './interceptors';
import { NPC_DEFINITIONS } from './npcs';
import { POI_TEMPLATES } from './poiTemplates';
import { INITIAL_POIS_BY_CELL } from './pois';
import { QUEST_DEFINITIONS } from './quests';

/**
 * Собирает определения контента и начальное состояние мира для валидатора.
 *
 * Справочники предметов, фракций и типов врагов передаются множествами ID,
 * поэтому валидатор не зависит от их внутренней формы.
 */
export function createReferenceIdSets(): ReferenceIdSets {
  return {
    itemIds: new Set(Object.keys(ITEMS_TEMPLATES_DB)),
    factionIds: new Set(Object.keys(INITIAL_FACTION_REPUTATION)),
    enemyTypeIds: new Set(Object.keys(ENEMY_TEMPLATES_DB)),
  };
}

export function createInitialDataBundle(): InitialDataBundle {
  return {
    cells: INITIAL_CELLS,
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
