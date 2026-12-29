/**
 * Проверяет определения действий (Actions) и событий входа (Interceptors).
 * Обходит как прямой результат, так и обе ветки проверки. Условия и эффекты
 * проверяет validateInteractionRules.ts, места подключения — validateExecutableSources.ts.
 */
import { isInnerFrameId } from '@/systems/interaction/frameIds';
import { regionEntry } from '@/systems/region/movement';
import type { InitialDataBundle, ValidationIssue } from '@/systems/validation/validateInitialData';
import {
  validateConditions,
  validateEffects,
  validateItemId,
} from '@/systems/validation/validateInteractionRules';
import {
  collectOutcomes,
  isPositiveInteger,
  isProbability,
} from '@/systems/validation/validationHelpers';
import { ACTION_CATEGORIES } from '@/types/action.types';
import type {
  ActionDefinition,
  ActionNumber,
  ActionResult,
  ActionTransition,
  WeightedActionResult,
} from '@/types/action.types';
import type { FrameDefinitionMap } from '@/types/frame.types';
import type { InterceptorDefinition } from '@/types/interceptor.types';
import type { NarrativeBlock } from '@/types/narrativeBlock.types';
import { GROUP_DEFENDERS_BLOCK, isDialogueLine } from '@/types/narrativeBlock.types';

export function validateNarrative(
  blocks: NarrativeBlock[],
  path: string,
  issues: ValidationIssue[],
): void {
  blocks.forEach((block, index) => {
    if (isDialogueLine(block) && block.speakerId.length === 0) {
      issues.push({ path: `${path}[${index}]`, message: 'Пустой speakerId' });
    }
  });
}

function validateFrameTransition(
  frameId: string,
  frames: FrameDefinitionMap,
  path: string,
  issues: ValidationIssue[],
) {
  if (!Object.hasOwn(frames, frameId)) {
    issues.push({ path, message: `Неизвестный frameId "${frameId}"` });
  } else if (!isInnerFrameId(frameId)) {
    issues.push({ path, message: `Переход frame не может открыть корневой Frame "${frameId}"` });
  } else {
    return frames[frameId];
  }
}

function validateDestination(
  transition: Extract<ActionTransition, { type: 'poi' | 'relocateToPoi' | 'enterRegion' }>,
  path: string,
  destinationCells: ReadonlyMap<string, string>,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
) {
  if (transition.type === 'enterRegion') {
    const map = bundle.regionMaps[transition.cellId];
    if (!map) {
      issues.push({
        path: path + '.cellId',
        message: 'У клетки назначения нет региональной карты',
      });
    } else if (!regionEntry(map, transition.entry)) {
      issues.push({
        path: path + '.entry',
        message: 'Въезд должен совпадать с одним из выходов клетки назначения',
      });
    }
    return;
  }
  const { poiId } = transition;
  const cellId = destinationCells.get(poiId);
  if (cellId === undefined) {
    issues.push({ path: path + '.poiId', message: `Неизвестный POI или клетка "${poiId}"` });
    return;
  }
  const map = bundle.regionMaps[cellId];
  if (!map) {
    issues.push({
      path: path + '.poiId',
      message: `У назначения "${poiId}" нет региональной карты`,
    });
    return;
  }
  if (transition.type === 'relocateToPoi' && poiId === cellId) {
    issues.push({
      path: path + '.poiId',
      message:
        'Для входа в другую клетку укажите enterRegion и въезд. Для возврата к родителю используйте parentPoi.',
    });
  }
}

/**
 * Переход может открыть следующую сцену или переместить партию в другое место.
 * Для перемещения нужно знать, в какой клетке окажется игрок и есть ли у неё карта.
 */
function validateTransition(
  transition: ActionTransition,
  resultPath: string,
  destinationCells: ReadonlyMap<string, string>,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
) {
  if (transition.time !== undefined && (!Number.isFinite(transition.time) || transition.time < 0)) {
    issues.push({
      path: `${resultPath}.transition.time`,
      message: 'Длительность перехода должна быть конечным неотрицательным числом минут',
    });
  }
  switch (transition.type) {
    case 'frame':
      return validateFrameTransition(
        transition.frameId,
        bundle.frames,
        `${resultPath}.transition.frameId`,
        issues,
      );
    case 'enterRegion':
    case 'poi':
    case 'relocateToPoi':
      return validateDestination(
        transition,
        resultPath + '.transition',
        destinationCells,
        bundle,
        issues,
      );
  }
}

/**
 * Проверяем числовые веса без запуска игровых формул. О нулевой сумме можно
 * судить заранее, только когда все веса известны без контекста сцены.
 */
function validateWeightedResults(
  outcome: WeightedActionResult[],
  outcomePath: string,
  issues: ValidationIssue[],
) {
  if (outcome.length === 0) {
    issues.push({ path: outcomePath, message: 'Пустой массив взвешенных результатов' });
    return;
  }

  let total = 0;
  for (const [index, { weight }] of outcome.entries()) {
    if (typeof weight === 'function') continue;
    if (!Number.isFinite(weight) || weight < 0) {
      issues.push({
        path: `${outcomePath}[${index}].weight`,
        message: 'Вес должен быть конечным неотрицательным числом',
      });
      return;
    }
    total += weight;
  }

  if (
    !Number.isFinite(total) ||
    (total === 0 && outcome.every(({ weight }) => typeof weight === 'number'))
  ) {
    issues.push({
      path: outcomePath,
      message: 'Суммарный вес должен быть конечным и положительным',
    });
  }
}

function outcomePath(path: string, checked: boolean, index: number): string {
  if (!checked) return path + '.result';
  return path + (index === 0 ? '.check.onSuccess' : '.check.onFail');
}

function validateChance(value: ActionNumber | undefined, path: string, issues: ValidationIssue[]) {
  if (typeof value === 'number' && !isProbability(value))
    issues.push({ path, message: `Должен быть в диапазоне 0..1, получено ${value}` });
}

function validateBranch(
  definition: ActionDefinition | InterceptorDefinition,
  kind: 'Action' | 'Interceptor',
  path: string,
  issues: ValidationIssue[],
) {
  const hasResult = definition.result !== undefined;
  const hasCheck = definition.check !== undefined;
  if (hasResult === hasCheck)
    issues.push({ path, message: kind + ' должен содержать ровно одно из "result" или "check"' });
}

function validateLimits(
  limits: ActionDefinition['executionLimit'],
  path: string,
  issues: ValidationIssue[],
): void {
  if (!limits) return;
  for (const limit of ['perDay', 'total'] as const) {
    const value = limits[limit];
    if (value !== undefined && !isPositiveInteger(value))
      issues.push({
        path: path + '.executionLimit.' + limit,
        message: `Должен быть положительным целым, получено ${value}`,
      });
  }
}

function validateAction(
  definition: ActionDefinition,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
) {
  if (definition.category !== undefined && !ACTION_CATEGORIES.includes(definition.category)) {
    issues.push({ path: `${path}.category`, message: 'Неизвестная категория Action' });
  }

  validateBranch(definition, 'Action', path, issues);
  if (definition.label.length === 0) issues.push({ path, message: 'Пустой label' });
  validateChance(definition.appearanceChance, path + '.appearanceChance', issues);
  if (definition.check?.type === 'chance')
    validateChance(definition.check.chance, path + '.check.chance', issues);
  validateLimits(definition.executionLimit, path, issues);
  validateConditions(definition.conditions, path + '.conditions', bundle, issues);
  validateConditions(definition.requirements, path + '.requirements', bundle, issues);
  definition.cost?.items?.forEach((item, index) =>
    validateItemId(item.itemId, `${path}.cost.items[${index}]`, bundle, issues),
  );
}

/**
 * Проверяет действие и каждый возможный результат, включая редкие варианты
 * случайного выбора. Путь ошибки сохраняет номер варианта и ветку проверки.
 */
export function validateActionsAndInterceptors(
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
): void {
  const destinationCells = new Map(bundle.cells.map(({ id }) => [id, id]));
  for (const [cellId, pois] of Object.entries(bundle.poisByCell)) {
    for (const poi of pois ?? []) destinationCells.set(poi.id, cellId);
  }

  function validateResult({ effects, narrative = [], transition }: ActionResult, path: string) {
    validateEffects(effects, path + '.effects', bundle, issues);
    validateNarrative(narrative, path + '.narrative', issues);
    const frame =
      transition && validateTransition(transition, path, destinationCells, bundle, issues);

    // У каждой ветки свой набор эффектов до показа результата и следующей сцены.
    const showsDefenders =
      narrative.includes(GROUP_DEFENDERS_BLOCK) ||
      frame?.narrative?.includes(GROUP_DEFENDERS_BLOCK);
    if (showsDefenders && !effects?.some(({ type }) => type === 'startGroupBattle')) {
      issues.push({
        path: path + '.effects',
        message: 'Для описания защитников нужен эффект startGroupBattle',
      });
    }
  }

  for (const [actionId, definition] of Object.entries(bundle.actions)) {
    const path = `ACTION_DEFINITIONS.${actionId}`;

    validateAction(definition, path, bundle, issues);
    collectOutcomes(definition).forEach((outcome, index) => {
      const at = outcomePath(path, definition.check !== undefined, index);
      if (Array.isArray(outcome)) validateWeightedResults(outcome, at, issues);
      const results = Array.isArray(outcome) ? outcome.map((entry) => entry.result) : [outcome];
      results.forEach((result, i) => {
        const resultPath = Array.isArray(outcome) ? `${at}[${i}].result` : at;
        validateResult(result, resultPath);
      });
    });
  }

  for (const [interceptorId, definition] of Object.entries(bundle.interceptors)) {
    const path = `INTERCEPTOR_DEFINITIONS.${interceptorId}`;

    validateBranch(definition, 'Interceptor', path, issues);
    validateChance(definition.appearanceChance, path + '.appearanceChance', issues);
    validateConditions(definition.conditions, path + '.conditions', bundle, issues);
    collectOutcomes(definition).forEach((result, index) => {
      validateResult(result, outcomePath(path, definition.check !== undefined, index));
    });
  }
}
