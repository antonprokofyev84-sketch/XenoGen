/**
 * Проверяет данные, из которых на карте собирается отряд. Сначала проверяются
 * сами архетипы, фракции и правила реакции отрядов. Затем — их сочетания у стартовых групп
 * и будущих отрядов баз. На эти гарантии опирается systems/region/groupProfile.ts.
 */
import { combineTargetPriorityWeights } from '@/systems/region/targetPriority';
import type { InitialDataBundle, ValidationIssue } from '@/systems/validation/validateInitialData';
import { isPositiveInteger } from '@/systems/validation/validationHelpers';
import { resolvePoiTemplateDetails } from '@/systems/world/initialWorldFactory';
import type { FactionDefinition } from '@/types/factions.types';
import type { GroupStatRange } from '@/types/groupArchetype.types';
import type {
  ReactionWindow,
  ReactionWindows,
  TargetPriorityWeights,
} from '@/types/groupReaction.types';
import { PLAYER_REGION_ACTOR_ID, TARGET_PRIORITY_AXES } from '@/types/groupReaction.types';
import type {
  GroupTemplateDefinition,
  InitialPoi,
  PoiPopulationDefinition,
  PoiTemplateDefinition,
} from '@/types/poiContent.types';

function inRange(value: number, min: number, max: number): boolean {
  return Number.isFinite(value) && value >= min && value <= max;
}

const statRanges = ['perception', 'scouting', 'stealth', 'maxStamina'] as const;

function isValidStatRange(
  { min, max }: GroupStatRange,
  stat: (typeof statRanges)[number],
): boolean {
  return inRange(min, 0, max) && Number.isFinite(max) && (stat !== 'maxStamina' || min > 0);
}

function validateAxes(
  weights: TargetPriorityWeights,
  path: string,
  issues: ValidationIssue[],
  kind: 'weight' | 'bias',
) {
  for (const axis of TARGET_PRIORITY_AXES) {
    const value = weights[axis];
    const valid = kind === 'bias' ? value > 0 : value >= 0;
    if (!Number.isFinite(value) || !valid)
      issues.push({
        path: `${path}.${axis}`,
        message:
          kind === 'bias'
            ? 'Множитель должен быть конечным и строго положительным'
            : 'Вес должен быть конечным и неотрицательным',
      });
  }
}

function validatePriorityWeights(
  weights: TargetPriorityWeights | undefined,
  path: string,
  issues: ValidationIssue[],
  kind: 'weight' | 'bias' = 'weight',
): void {
  if (weights === undefined) {
    issues.push({ path, message: 'Нужен полный набор трёх осей приоритета' });
    return;
  }
  validateAxes(weights, path, issues, kind);
  if (kind === 'bias') return;
  const sum = weights.advantage + weights.prosperity + weights.hostility;
  if (!Number.isFinite(sum) || sum <= 0)
    issues.push({ path, message: 'Сумма весов должна быть конечной и положительной' });
}

function findArchetype(bundle: InitialDataBundle, id: string | undefined) {
  if (id !== undefined && Object.hasOwn(bundle.groupArchetypes, id))
    return bundle.groupArchetypes[id];
}

function validateArchetypes(bundle: InitialDataBundle, issues: ValidationIssue[]): void {
  for (const [id, archetype] of Object.entries(bundle.groupArchetypes)) {
    const path = `GROUP_ARCHETYPE_PROFILES.${id}`;
    validatePriorityWeights(archetype.priorityBias, `${path}.priorityBias`, issues, 'bias');
    if (!Number.isFinite(archetype.baseWalkSpeed) || archetype.baseWalkSpeed < 0)
      issues.push({
        path: `${path}.baseWalkSpeed`,
        message: 'Скорость должна быть конечной и неотрицательной',
      });
    for (const stat of statRanges) {
      if (!isValidStatRange(archetype[stat], stat))
        issues.push({
          path: `${path}.${stat}`,
          message:
            'Нужен конечный упорядоченный неотрицательный диапазон, для stamina — положительный минимум',
        });
    }
  }
}

function validateRelations(bundle: InitialDataBundle, issues: ValidationIssue[]): void {
  for (const [observer, row] of Object.entries(bundle.factionRelations)) {
    if (!Object.hasOwn(bundle.factions, observer))
      issues.push({
        path: `FACTION_RELATIONS.${observer}`,
        message: 'Неизвестная фракция наблюдателя',
      });
    for (const [target, relation] of Object.entries(row)) {
      const path = `FACTION_RELATIONS.${observer}.${target}`;
      if (!Object.hasOwn(bundle.factions, target))
        issues.push({ path, message: 'Неизвестная фракция цели' });
      if (!inRange(relation, -100, 100))
        issues.push({ path, message: 'Отношение должно быть конечным в диапазоне -100..100' });
    }
  }
}

function isWindowObject(value: object) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validatePercentage(value: number, path: string, issues: ValidationIssue[]) {
  if (!inRange(value, 0, 100))
    issues.push({ path, message: 'Нужно конечное число в диапазоне 0..100' });
}

function validateWindowBounds(
  { max, from, to, slope }: ReactionWindow,
  path: string,
  issues: ValidationIssue[],
) {
  validatePercentage(max, path + '.max', issues);
  if (from !== undefined) validatePercentage(from, path + '.from', issues);
  if (to !== undefined) validatePercentage(to, path + '.to', issues);
  if (from !== undefined && to !== undefined && from > to)
    issues.push({ path: path + '.to', message: 'Правая граница должна быть не меньше from' });
  if (slope !== undefined && (!Number.isFinite(slope) || slope < 0))
    issues.push({
      path: path + '.slope',
      message: 'Наклон должен быть конечным и неотрицательным',
    });
}

function validateReactionRules(
  groupReactionRules: ReactionWindows,
  path: string,
  issues: ValidationIssue[],
) {
  if (!isWindowObject(groupReactionRules)) {
    issues.push({ path, message: 'Ожидается объект с правилами реакции отрядов фракции' });
    return;
  }
  for (const action of ['attack', 'avoid', 'help'] as const) {
    const window = groupReactionRules[action];
    if (window === undefined) continue;
    const prefix = `${path}.${action}`;
    if (!isWindowObject(window)) {
      issues.push({
        path: prefix,
        message: 'Для действия нужно указать максимальный шанс в поле max',
      });
      continue;
    }
    validateWindowBounds(window, prefix, issues);
    if (!('minDelta' in window)) continue;
    if (action !== 'help')
      issues.push({
        path: prefix + '.minDelta',
        message: 'Порог допустим только для помощи в бою',
      });
    else if (window.minDelta !== undefined && !inRange(window.minDelta, 0, 100))
      issues.push({
        path: prefix + '.minDelta',
        message: 'Порог должен быть конечным в диапазоне 0..100',
      });
  }
}

function validateFactions(bundle: InitialDataBundle, issues: ValidationIssue[]): void {
  for (const [id, faction] of Object.entries(bundle.factions)) {
    if (faction.isMercenary !== undefined && typeof faction.isMercenary !== 'boolean')
      issues.push({
        path: `FACTION_DEFINITIONS.${id}.isMercenary`,
        message: 'Признак наёмной фракции должен быть логическим значением',
      });
    validatePriorityWeights(
      faction.targetMotivation,
      `FACTION_DEFINITIONS.${id}.targetMotivation`,
      issues,
    );
    const validReputation =
      id === 'player'
        ? faction.initialReputation === 1000
        : inRange(faction.initialReputation, -100, 100);
    if (!validReputation)
      issues.push({
        path: `FACTION_DEFINITIONS.${id}.initialReputation`,
        message: 'Начальная репутация должна быть в -100..100; player использует служебное 1000',
      });
    if (faction.groupReactionRules !== undefined)
      validateReactionRules(
        faction.groupReactionRules,
        `FACTION_DEFINITIONS.${id}.groupReactionRules`,
        issues,
      );
  }
}

function validatePopulation(
  { movement, population }: PoiTemplateDefinition,
  sizeFromSpawn: boolean,
  path: string,
  issues: ValidationIssue[],
): void {
  if (!population) {
    if (movement) issues.push({ path, message: 'Мобильной группе нужна начальная численность' });
    return;
  }
  const { headcount, maxHeadcount } = population;
  if (headcount === undefined ? !sizeFromSpawn : !isPositiveInteger(headcount))
    issues.push({
      path: `${path}.headcount`,
      message: 'Начальная численность должна быть положительным целым',
    });
  if (
    maxHeadcount !== undefined &&
    (!isPositiveInteger(maxHeadcount) || maxHeadcount < (headcount ?? 1))
  )
    issues.push({
      path: `${path}.maxHeadcount`,
      message: 'Порог пополнения должен быть положительным целым не ниже начальной численности',
    });
  validateRecovery(population, path, issues);
}

function validateRecovery(
  population: PoiPopulationDefinition,
  path: string,
  issues: ValidationIssue[],
) {
  if (population.maxGroups !== undefined && !isPositiveInteger(population.maxGroups))
    issues.push({
      path: path + '.maxGroups',
      message: 'Лимит отрядов базы должен быть положительным целым',
    });
  for (const field of ['nightlyRecovery', 'minGarrison'] as const) {
    const value = population[field];
    if (value !== undefined && (!Number.isInteger(value) || value < 0))
      issues.push({
        path: `${path}.${field}`,
        message: 'Ночное восстановление и гарнизон должны быть целыми неотрицательными числами',
      });
  }
}

function validateGroupComposition(
  template: PoiTemplateDefinition,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
): void {
  if (template.movement !== undefined) {
    const archetype = findArchetype(bundle, template.archetypeId);
    if (!archetype)
      issues.push({
        path: `${path}.archetypeId`,
        message: 'Мобильной группе нужен существующий архетип',
      });
    if (archetype && template.movement.behavior !== 'stationary' && archetype.baseWalkSpeed <= 0)
      issues.push({
        path: `${path}.movement`,
        message: 'Для блуждания, патруля и сопровождения нужна положительная скорость архетипа',
      });
  } else if (template.archetypeId !== undefined)
    issues.push({
      path: `${path}.archetypeId`,
      message: 'Архетип задаётся только мобильной группе',
    });
}

function validateGroupTemplates(
  bundle: InitialDataBundle,
  spawnOnly: ReadonlySet<string>,
  issues: ValidationIssue[],
): void {
  for (const [id, template] of Object.entries(bundle.poiTemplates)) {
    const path = `POI_TEMPLATES.${id}`;
    validatePopulation(template, spawnOnly.has(id), `${path}.population`, issues);
    validateGroupComposition(template, path, bundle, issues);
    if (template.autoDetect === undefined) continue;
    if (template.movement === undefined)
      issues.push({
        path: `${path}.autoDetect`,
        message: 'Обнаружение акторов доступно только мобильной группе',
      });
    if (template.autoDetect !== true)
      issues.push({
        path: `${path}.autoDetect`,
        message: 'Автоматическое наблюдение задаётся как true',
      });
  }
}

/**
 * Даже допустимые по отдельности веса могут дать слишком большое произведение.
 * Проверяем те же значения, которые targetPriority.ts будет делить на их сумму.
 */
function validateCombinedWeights(
  template: GroupTemplateDefinition,
  faction: FactionDefinition,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
) {
  const motivation = faction.targetMotivation;
  const bias = findArchetype(bundle, template.archetypeId)?.priorityBias;
  if (motivation !== undefined && bias !== undefined)
    validatePriorityWeights(
      combineTargetPriorityWeights(motivation, bias),
      `${path}.priorityWeights`,
      issues,
    );
}

function validateMobileFaction(
  template: GroupTemplateDefinition,
  factionId: string,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
): void {
  const faction = bundle.factions[factionId];
  validateCombinedWeights(template, faction, path, bundle, issues);
  if (faction.groupReactionRules === undefined)
    issues.push({ path, message: 'Для фракции отряда необходимо задать groupReactionRules' });
}

function validateMercenaryFactions(
  poi: InitialPoi,
  bundle: InitialDataBundle,
  poiPath: string,
  issues: ValidationIssue[],
): void {
  const factions = poi.mercenaryFactions;
  if (factions === undefined) return;
  const path = poiPath + '.mercenaryFactions';
  const template = bundle.poiTemplates[poi.templateId];
  if (template?.movement?.behavior !== 'escort')
    issues.push({ path, message: 'Выбирать наёмную фракцию можно только для сопровождения' });
  if (poi.details.faction !== undefined)
    issues.push({ path, message: 'Нельзя одновременно задать фракцию и варианты найма' });
  if (!Array.isArray(factions) || !factions.length || new Set(factions).size !== factions.length) {
    issues.push({ path, message: 'Нужен непустой список фракций без повторов' });
    return;
  }
  // При найме может выпасть любой индекс, включая пропуск в разреженном массиве.
  for (const [index, id] of factions.entries()) {
    const optionPath = `${path}.${index}`;
    if (typeof id !== 'string' || !bundle.factions[id]?.isMercenary)
      issues.push({ path: optionPath, message: 'Ожидалась наёмная фракция' });
    else if (template?.movement) validateMobileFaction(template, id, optionPath, bundle, issues);
  }
}

/**
 * Определяет, какие фракции действительно могут встретиться на карте. У стартового
 * отряда фракцию может уточнить размещение, у отправляемого базой её задаёт шаблон.
 * spawnOnly содержит шаблоны, для которых стартовую численность всегда задаёт база.
 */
function validateGroupSources(
  bundle: InitialDataBundle,
  spawned: ReadonlySet<string>,
  issues: ValidationIssue[],
) {
  const mobileFactions = new Set<string>();
  const spawnOnly = new Set(spawned);

  function register(
    template: GroupTemplateDefinition,
    factionId: string | undefined,
    path: string,
  ) {
    if (factionId === undefined) {
      issues.push({ path, message: 'Мобильному актору нужна фракция' });
      return;
    }
    // Неизвестные ID уже отмечены у ссылки в placement или template.
    if (!Object.hasOwn(bundle.factions, factionId)) return;
    if (bundle.factions[factionId].isMercenary) {
      // В матрицу отношений уже попадёт фракция сопровождаемого отряда.
      if (template.movement.behavior !== 'escort')
        issues.push({ path, message: 'Наёмникам нужен приказ сопровождать нанимателя' });
    } else mobileFactions.add(factionId);
    validateMobileFaction(template, factionId, path, bundle, issues);
  }

  for (const id of spawned) {
    // В список попадают только мобильные шаблоны, проверенные в validateSpawnGroup.
    const template = bundle.poiTemplates[id] as GroupTemplateDefinition;
    register(template, template.details?.faction, `POI_TEMPLATES.${id}`);
  }
  for (const [cellId, pois] of Object.entries(bundle.poisByCell)) {
    pois?.forEach((poi) => {
      spawnOnly.delete(poi.templateId);
      const template = bundle.poiTemplates[poi.templateId];
      const path = `INITIAL_POIS_BY_CELL.${cellId}.${poi.id}`;
      validateMercenaryFactions(poi, bundle, path, issues);
      // Неизвестный template отдельно диагностирует общий валидатор POI.
      if (template?.movement === undefined) return;
      if (poi.id === PLAYER_REGION_ACTOR_ID)
        issues.push({ path, message: 'ID отряда игрока зарезервирован для регионального актора' });
      if (poi.mercenaryFactions === undefined)
        register(template, resolvePoiTemplateDetails(poi.details, template).faction, path);
    });
  }
  return { mobileFactions, spawnOnly };
}

export function validateGroupReactions(
  bundle: InitialDataBundle,
  spawned: ReadonlySet<string>,
  issues: ValidationIssue[],
): void {
  validateArchetypes(bundle, issues);
  validateRelations(bundle, issues);
  validateFactions(bundle, issues);
  const { mobileFactions, spawnOnly } = validateGroupSources(bundle, spawned, issues);
  validateGroupTemplates(bundle, spawnOnly, issues);
  // Проверяем оба направления. Репутация рейдеров у торговцев не задаёт автоматически
  // отношение рейдеров к торговцам.
  for (const observer of mobileFactions) {
    for (const target of mobileFactions) {
      if (bundle.factionRelations[observer]?.[target] === undefined)
        issues.push({
          path: `FACTION_RELATIONS.${observer}.${target}`,
          message: 'Отношение между фракциями отрядов обязательно',
        });
    }
  }
}
