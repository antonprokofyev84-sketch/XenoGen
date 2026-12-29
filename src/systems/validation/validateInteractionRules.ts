/**
 * Проверяет условия и эффекты, которые автор может задать для действий, событий,
 * квестовых таймеров и дневных правил POI. Доступные операции зависят от источника.
 * Например, у таймера квеста может не быть текущего собеседника.
 */
import type { InitialDataBundle, ValidationIssue } from '@/systems/validation/validateInitialData';
import { isPositiveInteger, isProbability } from '@/systems/validation/validationHelpers';
import type { NumericComparison } from '@/types/common.types';
import type {
  ActionCondition,
  DefeatedCondition,
  GroupCondition,
  QuestStatusCondition,
  QuestVarCondition,
  RegionLevelCondition,
} from '@/types/condition.types';
import { isGroupCondition } from '@/types/condition.types';
import type {
  Effect,
  GroupEffect,
  PoiEntryEffect,
  QuestEffect,
  RegionEffect,
  SpawnGroupEffect,
} from '@/types/gameEffect.types';
import {
  CURRENT_POI_TARGET,
  isGroupEffect,
  isQuestEffect,
  isQuestLifecycleEffect,
} from '@/types/gameEffect.types';
import { GROUP_REACTIONS } from '@/types/groupReaction.types';
import type { PoiTemplateDefinition } from '@/types/poiContent.types';
import { REGION_LEVEL_MAX, REGION_PARAMETER_KEYS, REGION_RAW_MAX } from '@/types/region.types';

type EffectSource = 'contextual' | 'questTimer';

export function validateItemId(
  itemId: string,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
) {
  if (!bundle.references.itemIds.has(itemId))
    issues.push({ path, message: `Неизвестный itemId "${itemId}"` });
}

function validateEnemy(
  enemyTypeId: string,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
) {
  if (!bundle.references.enemyTypeIds.has(enemyTypeId))
    issues.push({ path, message: `Неизвестный enemyTypeId "${enemyTypeId}"` });
}

function validateQuestId(
  questId: string,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
) {
  if (!(questId in bundle.quests))
    issues.push({ path, message: `Неизвестный questId "${questId}"` });
}

function validateGroupCondition(
  condition: GroupCondition,
  path: string,
  issues: ValidationIssue[],
) {
  if (condition.type === 'groupReaction') {
    if (!GROUP_REACTIONS.includes(condition.reaction))
      issues.push({ path, message: 'Неизвестная реакция группы' });
  } else if (typeof condition.value !== 'boolean') {
    issues.push({ path, message: 'Условие группы требует boolean value' });
  }
}

function validateProgress(
  condition: QuestVarCondition | QuestStatusCondition | DefeatedCondition,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
) {
  if (condition.type === 'defeated') {
    validateEnemy(condition.enemyTypeId, path, bundle, issues);
    if (condition.baselineFromVar)
      validateQuestId(condition.baselineFromVar.questId, path + '.baselineFromVar', bundle, issues);
    return;
  }
  validateQuestId(condition.questId, path, bundle, issues);
  if (
    condition.type === 'questVar' &&
    (condition.equals === undefined) === (condition.notEquals === undefined)
  )
    issues.push({ path, message: 'questVar требует ровно одно из "equals" или "notEquals"' });
}

export function validateNpcId(
  npcId: string,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
) {
  if (!(npcId in bundle.npcs)) issues.push({ path, message: `Неизвестный npcId "${npcId}"` });
}

function validateSubject(
  condition: ActionCondition,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
) {
  switch (condition.type) {
    case 'affection':
      if (condition.npcId !== undefined) validateNpcId(condition.npcId, path, bundle, issues);
      return;
    case 'timesMet':
      return validateNpcId(condition.npcId, path, bundle, issues);
    case 'reputation':
      if (condition.factionId !== undefined && !Object.hasOwn(bundle.factions, condition.factionId))
        issues.push({ path, message: `Неизвестный factionId "${condition.factionId}"` });
      break;
  }
}

function validateRegionBounds(
  bounds: NumericComparison,
  limit: number,
  path: string,
  issues: ValidationIssue[],
) {
  for (const key of ['min', 'max'] as const) {
    const value = bounds[key];
    if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > limit))
      issues.push({ path: `${path}.${key}`, message: `Порог должен быть в диапазоне 0..${limit}` });
  }
  if (bounds.min !== undefined && bounds.max !== undefined && bounds.min > bounds.max)
    issues.push({ path, message: 'Нижний порог не может превышать верхний' });
}

function validateRegionLevel(
  condition: RegionLevelCondition,
  path: string,
  issues: ValidationIssue[],
) {
  if (!REGION_PARAMETER_KEYS.includes(condition.param))
    issues.push({ path, message: `Неизвестный региональный параметр "${condition.param}"` });
  validateRegionBounds(condition, REGION_LEVEL_MAX, path, issues);
  const { exact } = condition;
  if (exact !== undefined && (!Number.isInteger(exact) || exact < 0 || exact > REGION_LEVEL_MAX))
    issues.push({
      path: `${path}.exact`,
      message: `Уровень должен быть целым от 0 до ${REGION_LEVEL_MAX}`,
    });
}

/**
 * Проверяет ссылки и допустимые значения условий до игры. Во время встречи
 * их истинность определяет systems/interaction/conditions.ts.
 */
export function validateConditions(
  conditions: ActionCondition[] | undefined,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
): void {
  conditions?.forEach((condition, index) => {
    const at = `${path}[${index}]`;
    if (isGroupCondition(condition)) return validateGroupCondition(condition, at, issues);
    switch (condition.type) {
      case 'defeated':
      case 'questVar':
      case 'questStatus':
        return validateProgress(condition, at, bundle, issues);
      case 'item':
        return validateItemId(condition.itemId, at, bundle, issues);
      case 'regionLevel':
        return validateRegionLevel(condition, at, issues);
      default:
        validateSubject(condition, at, bundle, issues);
    }
  });
}

function validateGroupEffect(
  effect: GroupEffect,
  effectPath: string,
  source: EffectSource,
  issues: ValidationIssue[],
): void {
  if (effect.type !== 'setGroupReaction') {
    if (source === 'questTimer')
      issues.push({
        path: effectPath,
        message: effect.type + ' требует текущую встречу с группой',
      });
    return;
  }
  if (effect.memoryMinutes !== undefined && !isPositiveInteger(effect.memoryMinutes))
    issues.push({
      path: effectPath,
      message: 'Срок памяти должен быть положительным целым числом минут',
    });
  if (!GROUP_REACTIONS.includes(effect.reaction))
    issues.push({ path: effectPath, message: 'Неизвестная реакция группы' });
  if (effect.poiId !== CURRENT_POI_TARGET || source === 'questTimer')
    issues.push({
      path: effectPath,
      message: 'setGroupReaction адресует только текущую встречу через $currentPoi',
    });
}

function validateQuestEffect(
  effect: QuestEffect,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
) {
  validateQuestId(effect.questId, path, bundle, issues);
  if (effect.type === 'snapshotDefeatedCount')
    validateEnemy(effect.enemyTypeId, path, bundle, issues);
  if (effect.type === 'setQuestStage') {
    const quest = bundle.quests[effect.questId];
    if (quest && !(effect.stageId in quest.stages))
      issues.push({
        path,
        message: `Квест "${effect.questId}" не содержит стадию "${effect.stageId}"`,
      });
  }
}

function validateEntryEffect(
  effect: PoiEntryEffect,
  effectPath: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
  source: EffectSource,
) {
  if (effect.type === 'disablePoiEntryForDays' && !isPositiveInteger(effect.days)) {
    issues.push({
      path: effectPath,
      message: `"days" должен быть положительным целым, получено ${effect.days}`,
    });
  }
  if (effect.poiId === CURRENT_POI_TARGET) {
    if (source === 'questTimer') {
      issues.push({
        path: effectPath,
        message: `Для ${effect.type} в таймере укажите конкретный poiId вместо ${CURRENT_POI_TARGET}`,
      });
    }
  } else if (
    !Object.values(bundle.poisByCell).some((pois) => pois?.some((poi) => poi.id === effect.poiId))
  ) {
    issues.push({
      path: `${effectPath}.poiId`,
      message: `Неизвестный POI "${effect.poiId}" для ${effect.type}`,
    });
  }
}

function validateChance(chance: number | undefined, path: string, issues: ValidationIssue[]) {
  if (chance !== undefined && (!Number.isFinite(chance) || !isProbability(chance)))
    issues.push({ path: `${path}.chance`, message: 'Вероятность должна быть в диапазоне 0..1' });
}

function validateParameterEffect(
  effect: RegionEffect,
  effectPath: string,
  issues: ValidationIssue[],
  source: EffectSource | 'onDayPass',
) {
  if (source === 'questTimer') {
    issues.push({
      path: effectPath,
      message: `Эффект ${effect.type} требует текущий POI, которого у таймера нет`,
    });
  }
  if (!REGION_PARAMETER_KEYS.includes(effect.cellParam)) {
    issues.push({
      path: effectPath,
      message: `Неизвестный региональный параметр "${effect.cellParam}"`,
    });
  }
  if (!Number.isFinite(effect.delta))
    issues.push({ path: `${effectPath}.delta`, message: 'Изменение должно быть конечным числом' });
  validateRegionBounds(effect, REGION_RAW_MAX, effectPath, issues);
  if (source !== 'onDayPass') validateChance(effect.chance, effectPath, issues);
}

function isValidGroupSize(size: SpawnGroupEffect['headcount']) {
  return isPositiveInteger(size?.min) && isPositiveInteger(size.max) && size.min <= size.max;
}

/**
 * Сверяет диапазон численности с шаблоном будущего отряда. Достаточно ли бойцов
 * у базы в конкретную ночь, определится в systems/region/spawnGroup.ts.
 */
function validateSpawnGroup(
  { templateId, headcount }: SpawnGroupEffect,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
): boolean {
  const group = bundle.poiTemplates[templateId];
  if (!group?.movement) {
    issues.push({
      path: path + '.templateId',
      message: 'Для отправки нужен шаблон мобильной группы',
    });
    return false;
  }
  const limit = group.population?.maxHeadcount;
  if (!isValidGroupSize(headcount))
    issues.push({
      path: path + '.headcount',
      message: 'Нужны целые границы размера отряда 1 ≤ min ≤ max',
    });
  else if (limit !== undefined && headcount.max > limit)
    issues.push({
      path: path + '.headcount.max',
      message: 'Размер отряда превышает maxHeadcount шаблона',
    });
  return true;
}

/**
 * Проверяет дневные правила одного шаблона и возвращает ID отрядов, которые он
 * может создать. Для каждого правила один шанс управляет сразу всеми его эффектами.
 */
export function validateDayPassRules(
  template: PoiTemplateDefinition,
  templatePath: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
): Set<string> {
  const rules = template.onDayPass;
  const path = templatePath + '.onDayPass';
  const groups = new Set<string>();
  if (rules === undefined) return groups;
  if (!Array.isArray(rules)) {
    issues.push({ path, message: 'onDayPass должен быть списком правил' });
    return groups;
  }
  rules.forEach((rule, index) => {
    const at = `${path}[${index}]`;
    validateChance(rule.chance, at, issues);
    if (rule.conditions !== undefined && !Array.isArray(rule.conditions))
      issues.push({ path: `${at}.conditions`, message: 'Ожидается список условий' });
    else
      rule.conditions?.forEach((condition, i) => {
        const target = `${at}.conditions[${i}]`;
        if (condition.type === 'regionLevel') validateRegionLevel(condition, target, issues);
        else
          issues.push({
            path: target,
            message: `Условие ${condition.type} недоступно в onDayPass`,
          });
      });
    if (!Array.isArray(rule.effects) || rule.effects.length === 0) {
      issues.push({
        path: `${at}.effects`,
        message: 'Дневному правилу нужен непустой список эффектов',
      });
      return;
    }
    rule.effects.forEach((effect, i) => {
      const target = `${at}.effects[${i}]`;
      if (effect.chance !== undefined)
        issues.push({ path: target + '.chance', message: 'Укажите chance у правила onDayPass' });
      const { type } = effect;
      switch (type) {
        case 'changeRegionParameter':
          return validateParameterEffect(effect, target, issues, 'onDayPass');
        case 'spawnGroup':
          if (validateSpawnGroup(effect, target, bundle, issues)) groups.add(effect.templateId);
          break;
        default:
          issues.push({ path: target, message: `Эффект ${type} недоступен в onDayPass` });
      }
    });
  });
  if (groups.size && (template.movement || template.population?.maxGroups === undefined))
    issues.push({
      path: templatePath + '.population.maxGroups',
      message: 'Для отправки нужна статичная база с населением и лимитом отрядов',
    });
  return groups;
}

/**
 * Проверяет один блок последствий. Источник задаёт, есть ли доступ к текущей
 * сцене. В одном блоке нельзя дважды менять состояние одного квеста через команды
 * его жизненного цикла.
 */
export function validateEffects(
  effects: Effect[] | undefined,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
  source: EffectSource = 'contextual',
): void {
  if (!effects) return;
  const lifecycleQuestIds = new Set<string>();
  effects.forEach((effect: Effect | SpawnGroupEffect, index) => {
    const effectPath = `${path}[${index}]`;
    if (effect.type === 'spawnGroup') {
      issues.push({ path: effectPath, message: 'Отправлять группы можно только в onDayPass базы' });
      return;
    }
    if (isGroupEffect(effect)) return validateGroupEffect(effect, effectPath, source, issues);
    if (isQuestEffect(effect)) {
      if (isQuestLifecycleEffect(effect)) {
        if (lifecycleQuestIds.has(effect.questId)) {
          issues.push({
            path: effectPath,
            message: `Несколько lifecycle-эффектов квеста "${effect.questId}" в одном блоке effects`,
          });
        }
        lifecycleQuestIds.add(effect.questId);
      }

      return validateQuestEffect(effect, effectPath, bundle, issues);
    }
    validateWorldEffect(effect, effectPath, bundle, issues, source);
  });
}

function validateWorldEffect(
  effect: Exclude<Effect, GroupEffect | QuestEffect>,
  effectPath: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
  source: EffectSource,
) {
  switch (effect.type) {
    case 'addItem':
    case 'removeItem':
      return validateItemId(effect.itemId, effectPath, bundle, issues);
    case 'disablePoiEntryForDays':
    case 'setPoiEntryDisabled':
      return validateEntryEffect(effect, effectPath, bundle, issues, source);
    case 'changeRegionParameter':
      return validateParameterEffect(effect, effectPath, issues, source);
    case 'markCurrentPoiForRemoval':
    case 'modifyTension':
      if (source === 'questTimer') {
        const subject = { modifyTension: 'текущего NPC', markCurrentPoiForRemoval: 'текущий POI' }[
          effect.type
        ];
        issues.push({
          path: effectPath,
          message: `Эффект ${effect.type} требует ${subject}, которого у таймера нет`,
        });
      }
      break;
  }
}
