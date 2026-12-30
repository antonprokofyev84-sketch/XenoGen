/**
 * Собирает характеристики и поведение конкретного отряда из данных мира.
 * Численность берём у экземпляра POI, архетип — у шаблона, правила реакции
 * и мотивацию — у фракции. Здесь сходятся пути создания карты и личной встречи с группой.
 */
import { FACTION_DEFINITIONS } from '@/data/initial/factions';
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import type { StoreState } from '@/state/useGameState';
import { relationFactionId } from '@/systems/region/actors';
import { resolveGroupCharacteristics } from '@/systems/region/groupCharacteristics';
import { resolveTargetPriorityWeights } from '@/systems/region/targetPriority';
import type { GroupTemplateDefinition } from '@/types/poiContent.types';
import type { MobilePoiInstance, NonCellPoiNode } from '@/types/worldNode.types';

/** Тот же расчёт для снимка карты и сохранённых участников боя в обзоре. */
export function resolveGroupStats(poi: NonCellPoiNode) {
  // Снимок, открытый контакт и стороны активного боя используют только мобильные POI.
  const {
    group: { employerFactionId },
    population: { headcount },
    regionLevelOverrides,
  } = poi as MobilePoiInstance;
  const template = POI_TEMPLATES[poi.templateId] as GroupTemplateDefinition;
  const { fighterPower, baseWalkSpeed, maxStamina, perception, scouting } =
    resolveGroupCharacteristics(template.archetypeId, regionLevelOverrides);
  return {
    template,
    employerFactionId,
    headcount,
    fighterPower,
    baseWalkSpeed,
    maxStamina,
    scout: template.autoDetect ? { perception, scouting } : undefined,
  };
}

/**
 * Наёмник сохраняет правила реакции и веса целей своей фракции. Как он относится
 * к игроку, определяет репутация игрока у нанимателя.
 */
export function resolveGroupProfile(state: StoreState, poi: NonCellPoiNode) {
  // validateGroupReactions требует фракцию для каждого мобильного placement.
  const faction = poi.details.faction!;
  const { groupReactionRules, targetMotivation } = FACTION_DEFINITIONS[faction];
  const { template, ...stats } = resolveGroupStats(poi);
  return {
    ...stats,
    faction,
    priorityWeights: resolveTargetPriorityWeights(template.archetypeId, targetMotivation),
    // validateGroupReactions требует правила для фракций всех отрядов, включая наёмную охрану.
    groupReactionRules: groupReactionRules!,
    reputation: state.factions.reputationById[relationFactionId(faction, stats.employerFactionId)],
  };
}
