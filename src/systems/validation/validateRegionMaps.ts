/**
 * Проверяет, можно ли разместить данные мира на региональных картах. Сюда входят
 * размеры и выходы, дерево мест, позиции отрядов, остановки караванов и связи
 * охраны с нанимателем. Возможности самого отряда проверяет validateGroupReactions.ts.
 */
import { ESCORT_RULES, REGION_POI_ID_PREFIX } from '@/data/region.rules';
import { patrolAnchorId } from '@/systems/region/groupPatrol';
import { regionEntry } from '@/systems/region/movement';
import type { InitialDataBundle, ValidationIssue } from '@/systems/validation/validateInitialData';
import { isPositiveInteger } from '@/systems/validation/validationHelpers';
import {
  groupPlacementAtBase,
  resolvePoiTemplateDetails,
} from '@/systems/world/initialWorldFactory';
import type {
  InitialPoi,
  InitialPoiDetails,
  PoiTemplateDefinition,
} from '@/types/poiContent.types';
import type {
  PoiMovementDefinition,
  RegionMapDefinition,
  RegionMovementTarget,
  RegionPoint,
  RegionSize,
} from '@/types/region.types';
import {
  POI_DISCOVERY_STATES,
  REGION_LEVEL_MAX,
  REGION_LEVEL_MIN,
  REGION_MAP_EFFECT_TYPES,
  REGION_MAP_EFFECT_VISIBILITIES,
  REGION_PARAMETER_KEYS,
  REGION_RAW_MAX,
  REGION_RAW_MIN,
} from '@/types/region.types';

const CELL_ID_PATTERN = /^\d+-\d+$/;
type GroupsByBase = ReadonlyMap<string, ReadonlySet<string>>;

function validateCells(bundle: InitialDataBundle, issues: ValidationIssue[]): void {
  const seenIds = new Set<string>();

  bundle.cells.forEach((cell, index) => {
    const path = `INITIAL_CELLS[${index}]`;

    if (!CELL_ID_PATTERN.test(cell.id)) {
      issues.push({
        path,
        message: `CellId "${cell.id}" не соответствует формату "{col}-{row}"`,
      });
    }

    if (seenIds.has(cell.id)) {
      issues.push({ path, message: `Дублирующийся CellId "${cell.id}"` });
    }
    seenIds.add(cell.id);

    for (const key of REGION_PARAMETER_KEYS) {
      const value = cell.details.regionParameters[key];

      if (value === undefined) {
        issues.push({
          path: `${path}.details.regionParameters`,
          message: `Отсутствует региональный параметр "${key}"`,
        });
        continue;
      }

      if (!Number.isFinite(value) || value < REGION_RAW_MIN || value > REGION_RAW_MAX) {
        issues.push({
          path: `${path}.details.regionParameters.${key}`,
          message: `Ожидается конечное число в диапазоне ${REGION_RAW_MIN}..${REGION_RAW_MAX}, получено ${value}`,
        });
      }
    }
  });
}

function validateRegionPoint(
  point: RegionPoint,
  size: RegionSize,
  path: string,
  issues: ValidationIssue[],
): void {
  for (const [axis, dimension] of [
    ['x', 'width'],
    ['y', 'height'],
  ] as const) {
    const value = point[axis];
    const limit = size[dimension];

    if (!Number.isFinite(value) || value < 0 || value > limit) {
      issues.push({
        path: `${path}.${axis}`,
        message: `Координата должна быть конечным числом в пределах 0..${limit}`,
      });
    }
  }
}

/**
 * Начинает со стартовой клетки и геометрии карт. Затем сверяет с ними все размещения,
 * включая отряды, которые появятся только после ночной отправки с базы.
 */
export function validateRegionMaps(
  bundle: InitialDataBundle,
  groupsByBase: GroupsByBase,
  issues: ValidationIssue[],
): void {
  validateCells(bundle, issues);
  const cellIds = new Set(bundle.cells.map((cell) => cell.id));

  const { cellId: startCellId, position } = bundle.initialPartyPosition;
  const startMap = bundle.regionMaps[startCellId];
  if (startMap) {
    validateRegionPoint(position, startMap.size, 'INITIAL_PARTY_POSITION.position', issues);
  } else {
    issues.push({
      path: 'INITIAL_PARTY_POSITION.cellId',
      message: 'Стартовой клетке нужна региональная карта',
    });
  }

  for (const [cellId, regionMap] of Object.entries(bundle.regionMaps)) {
    if (regionMap === undefined) continue;
    const path = `REGION_MAP_DEFINITIONS.${cellId}`;

    if (!cellIds.has(cellId)) {
      issues.push({ path, message: 'Карта ссылается на несуществующую клетку' });
    }

    (['width', 'height'] as const).forEach((dimension) => {
      const value = regionMap.size[dimension];
      if (!Number.isFinite(value) || value <= 0) {
        issues.push({
          path: `${path}.size.${dimension}`,
          message: 'Размер должен быть конечным положительным числом',
        });
      }
    });

    if (regionMap.background.trim().length === 0) {
      issues.push({ path: `${path}.background`, message: 'Фон карты не должен быть пустым' });
    }

    regionMap.exits?.forEach((exit, index) =>
      validateRegionPoint(exit, regionMap.size, `${path}.exits[${index}]`, issues),
    );
  }

  validatePoiPlacements(bundle, cellIds, groupsByBase, issues);
}

function validateDiscoveryDifficulty(
  value: number | undefined,
  path: string,
  issues: ValidationIssue[],
): void {
  if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
    issues.push({
      path,
      message: `Сложность должна быть конечным неотрицательным числом, получено ${value}`,
    });
  }
}

function validatePoiIds(
  bundle: InitialDataBundle,
  cellIds: ReadonlySet<string>,
  issues: ValidationIssue[],
): void {
  const poiIds = new Set<string>();

  for (const pois of Object.values(bundle.poisByCell)) {
    for (const poi of pois ?? []) {
      if (poi.id.startsWith(REGION_POI_ID_PREFIX)) {
        issues.push({
          path: `INITIAL_POIS_BY_CELL.${poi.id}`,
          message: `Префикс "${REGION_POI_ID_PREFIX}" зарезервирован для динамических POI`,
        });
      }
      if (cellIds.has(poi.id) || poiIds.has(poi.id)) {
        issues.push({ path: `INITIAL_POIS_BY_CELL.${poi.id}`, message: 'Дублирующийся PoiId' });
      }
      poiIds.add(poi.id);
    }
  }
}

/**
 * Сопоставляет шаблон с конкретной позицией в клетке. Для каждой базы также
 * строит пробное размещение её будущих патрулей через ту же groupPlacementAtBase,
 * которой пользуется игра.
 */
function validatePoiPlacements(
  bundle: InitialDataBundle,
  cellIds: ReadonlySet<string>,
  groupsByBase: GroupsByBase,
  issues: ValidationIssue[],
): void {
  validatePoiIds(bundle, cellIds, issues);
  for (const [cellId, pois] of Object.entries(bundle.poisByCell)) {
    if (!cellIds.has(cellId)) {
      issues.push({
        path: `INITIAL_POIS_BY_CELL.${cellId}`,
        message: 'Группа ссылается на несуществующую клетку',
      });
    }

    const regionMap = bundle.regionMaps[cellId];
    const entries = pois ?? [];
    const placements = new Map(entries.map((poi) => [poi.id, poi]));
    function validateGroupPosition(poi: InitialPoi, path: string) {
      const movement = bundle.poiTemplates[poi.templateId]?.movement;
      if (!movement) return;
      if (poi.parentId !== cellId || !regionMap || !poi.regionPosition) {
        issues.push({
          path,
          message: 'Мобильный POI должен быть прямым ребёнком клетки с картой и позицией',
        });
        return;
      }
      switch (movement.behavior) {
        case 'tradeRoute':
        case 'route':
          return validateRoutePlacement(poi, movement, regionMap, placements, bundle, path, issues);
        case 'patrol':
        case 'escort':
          return validatePatrolAnchor(poi, movement, regionMap, placements, bundle, path, issues);
      }
    }

    entries.forEach((poi) => {
      const path = `INITIAL_POIS_BY_CELL.${cellId}.${poi.id}`;

      if (!Object.hasOwn(bundle.poiTemplates, poi.templateId)) {
        issues.push({ path, message: `Неизвестный templateId "${poi.templateId}"` });
      }

      validateParentChain(poi, cellId, placements, path, issues);
      validateGroupBase(poi, placements, bundle, path, issues);
      validateGroupPosition(poi, path);
      // Применяем те же проверки к позиции и целям будущей группы на карте каждой базы.
      for (const templateId of groupsByBase.get(poi.templateId) ?? []) {
        validateGroupPosition(
          groupPlacementAtBase(poi, REGION_POI_ID_PREFIX + templateId, templateId),
          `${path}.spawnGroup.${templateId}`,
        );
      }
      validatePosition(poi.regionPosition, poi.parentId === cellId, regionMap?.size, path, issues);
      validatePoiDetails(poi.details, bundle, path, issues);
    });
  }
}

function validateGroupBase(
  poi: InitialPoi,
  placements: ReadonlyMap<string, InitialPoi>,
  bundle: InitialDataBundle,
  path: string,
  issues: ValidationIssue[],
): void {
  if (poi.shelterId === undefined) return;
  if (!bundle.poiTemplates[poi.templateId]?.movement) {
    issues.push({
      path: path + '.shelterId',
      message: 'Базу можно указать только мобильной группе',
    });
    return;
  }
  const base = placements.get(poi.shelterId);
  if (base && base.parentId === poi.parentId) {
    const template = bundle.poiTemplates[base.templateId];
    if (template?.population && !template.movement) return;
  }
  issues.push({
    path: path + '.shelterId',
    message: 'Базой должен быть статичный POI с населением в той же клетке',
  });
}

function validateRoutePlacement(
  poi: InitialPoi,
  movement: Extract<PoiMovementDefinition, { behavior: 'route' | 'tradeRoute' }>,
  map: RegionMapDefinition,
  placements: ReadonlyMap<string, InitialPoi>,
  bundle: InitialDataBundle,
  path: string,
  issues: ValidationIssue[],
): void {
  function checkPlace(id: string, field: string) {
    const place = placements.get(id);
    if (
      !place ||
      place.parentId !== poi.parentId ||
      !place.regionPosition ||
      bundle.poiTemplates[place.templateId]?.movement
    ) {
      issues.push({ path: field, message: `Цель "${id}" должна быть статичным POI на этой карте` });
    }
  }

  function checkTarget(target: RegionMovementTarget, field: string) {
    switch (target.type) {
      case 'point':
        validateRegionPoint(target.position, map.size, field + '.position', issues);
        break;
      case 'poi':
        checkPlace(target.poiId, field);
        break;
      default:
        issues.push({ path: field, message: 'Цель маршрута должна быть точкой или POI' });
    }
  }

  switch (movement.behavior) {
    case 'tradeRoute':
      if (!regionEntry(map, poi.regionPosition)) {
        issues.push({
          path: path + '.regionPosition',
          message: 'Торговый рейс должен начинаться у одного из выходов региона',
        });
      }
      for (const id of movement.stopCandidates) checkPlace(id, path + '.movement.stopCandidates');
      break;
    case 'route':
      if (movement.finish) checkTarget(movement.finish, path + '.movement.finish');
      movement.stops.forEach(({ target }, index) =>
        checkTarget(target, path + '.movement.stops.' + index + '.target'),
      );
      break;
  }
}

/**
 * Каждый путь от комнаты через родительские места должен закончиться в своей клетке.
 * Цикл в этой цепочке помешал бы найти выход на карту.
 */
function validateParentChain(
  poi: InitialPoi,
  cellId: string,
  placements: ReadonlyMap<string, InitialPoi>,
  path: string,
  issues: ValidationIssue[],
): void {
  const visited = new Set([poi.id]);
  let parentId = poi.parentId;
  while (parentId !== cellId) {
    const parent = placements.get(parentId);
    if (!parent) {
      issues.push({
        path: path + '.parentId',
        message: 'Родитель "' + parentId + '" должен принадлежать клетке ' + cellId,
      });
      break;
    }
    if (visited.has(parentId)) {
      issues.push({ path: path + '.parentId', message: 'Цикл в дереве POI' });
      break;
    }
    visited.add(parentId);
    parentId = parent.parentId;
  }
}

/**
 * Проверяет цепочку следования. Например, охрана может двигаться за караваном,
 * но если он тоже следует за этой охраной, фоновый расчёт не сможет определить,
 * чью конечную позицию вычислять первой.
 */
function validatePatrolAnchor(
  poi: InitialPoi,
  movement: Extract<PoiMovementDefinition, { behavior: 'patrol' | 'escort' }>,
  map: RegionMapDefinition,
  placements: ReadonlyMap<string, InitialPoi>,
  bundle: InitialDataBundle,
  poiPath: string,
  issues: ValidationIssue[],
): void {
  // При пересчёте закрытого региона каждый патруль размещается после своего якоря.
  function checkTarget(id: string, path: string) {
    const target = placements.get(id);
    if (!target || target.parentId !== poi.parentId || !target.regionPosition) {
      issues.push({ path, message: 'Якорь патруля должен быть POI с позицией в том же регионе' });
      return;
    }
    const visited = new Set([poi.id]);
    let current: InitialPoi | undefined = target;
    while (current) {
      if (visited.has(current.id)) {
        issues.push({ path, message: 'Цикл в цепочке якорей патруля или сопровождения' });
        return;
      }
      visited.add(current.id);
      const next: PoiMovementDefinition | undefined =
        bundle.poiTemplates[current.templateId]?.movement;
      const anchorId: string | undefined = next && patrolAnchorId(next);
      if (anchorId === undefined) break;
      current = placements.get(anchorId);
    }
    return target;
  }

  function checkEmployer(escortTargetId: string) {
    const path = poiPath + '.movement.escortTargetId';
    const target = checkTarget(escortTargetId, path);
    if (!target) return;
    if (!bundle.poiTemplates[target.templateId]?.movement)
      issues.push({ path, message: 'Цель сопровождения должна быть мобильной группой' });
    if (!isMercenaryPlacement(poi, bundle)) return;
    if (!map.exits?.length)
      issues.push({
        path: poiPath,
        message: 'Наёмникам нужен выход из региона при потере нанимателя',
      });
    if (isMercenaryPlacement(target, bundle))
      issues.push({ path, message: 'Нанимателю нужна собственная фракция с отношениями' });
  }

  if (movement.behavior === 'escort') return checkEmployer(movement.escortTargetId);
  const path = poiPath + '.movement.anchor';
  switch (movement.anchor?.type) {
    case 'source':
      if (poi.shelterId === undefined)
        issues.push({ path, message: 'Для якоря source нужна отправляющая база или shelterId' });
      break;
    case 'point':
      validateRegionPoint(movement.anchor.position, map.size, path, issues);
      break;
    case 'poi':
      checkTarget(movement.anchor.poiId, path);
      break;
  }
}

/**
 * Точка на карте нужна прямым детям клетки. Для вложенной комнаты положение
 * на карте определяется зданием, в котором она находится.
 */
function validatePosition(
  position: RegionPoint | undefined,
  directChild: boolean,
  size: RegionSize | undefined,
  path: string,
  issues: ValidationIssue[],
): void {
  if (position !== undefined) {
    if (!directChild) {
      issues.push({
        path: `${path}.regionPosition`,
        message: 'Позиция на карте разрешена только прямому ребёнку корневой клетки',
      });
    }
    if (size) {
      validateRegionPoint(position, size, `${path}.regionPosition`, issues);
    } else {
      issues.push({
        path: `${path}.regionPosition`,
        message: 'У корневой клетки POI нет региональной карты',
      });
    }
  } else if (directChild && size) {
    issues.push({
      path: `${path}.regionPosition`,
      message: 'Прямому ребёнку клетки с картой нужна региональная позиция',
    });
  }
}

function isMercenaryPlacement(poi: InitialPoi, bundle: InitialDataBundle) {
  if (poi.mercenaryFactions) return true;
  const { faction } = resolvePoiTemplateDetails(poi.details, bundle.poiTemplates[poi.templateId]);
  return faction !== undefined && bundle.factions[faction]?.isMercenary === true;
}

function validatePoiDetails(
  details: InitialPoiDetails,
  bundle: InitialDataBundle,
  path: string,
  issues: ValidationIssue[],
): void {
  const { discoveryState, discoveryDifficulty, faction } = details;
  if (discoveryState !== undefined && !POI_DISCOVERY_STATES.includes(discoveryState)) {
    issues.push({
      path: `${path}.details.discoveryState`,
      message: `Неизвестное состояние обнаружения: ${discoveryState}`,
    });
  }
  validateDiscoveryDifficulty(discoveryDifficulty, `${path}.details.discoveryDifficulty`, issues);

  validatePoiTimers(details, path, issues);

  if (faction !== undefined && !Object.hasOwn(bundle.factions, faction)) {
    issues.push({
      path: `${path}.details.faction`,
      message: `Неизвестная фракция "${faction}"`,
    });
  }
}

function validatePoiTimers(
  { lifetimeDaysLeft, entryDisabledDaysLeft }: InitialPoiDetails,
  path: string,
  issues: ValidationIssue[],
): void {
  if (
    lifetimeDaysLeft !== undefined &&
    lifetimeDaysLeft !== null &&
    !isPositiveInteger(lifetimeDaysLeft)
  ) {
    issues.push({
      path: `${path}.details.lifetimeDaysLeft`,
      message: `Должен быть null либо положительным целым, получено ${lifetimeDaysLeft}`,
    });
  }

  if (entryDisabledDaysLeft !== undefined && !isPositiveInteger(entryDisabledDaysLeft)) {
    issues.push({
      path: `${path}.details.entryDisabledDaysLeft`,
      message: `Должен быть положительным целым, получено ${entryDisabledDaysLeft}`,
    });
  }
}

function validateMarker(template: PoiTemplateDefinition, path: string, issues: ValidationIssue[]) {
  const effect = template.mapEffect;
  if (
    effect !== undefined &&
    (!REGION_MAP_EFFECT_TYPES.includes(effect?.type) ||
      !REGION_MAP_EFFECT_VISIBILITIES.includes(effect.visibility))
  ) {
    issues.push({
      path: path + '.mapEffect',
      message: `Допустимые типы эффекта карты — ${REGION_MAP_EFFECT_TYPES.join(', ')}, видимость — ${REGION_MAP_EFFECT_VISIBILITIES.join(', ')}`,
    });
  }
  if (
    template.medallionSize !== undefined &&
    (template.movement || !['small', 'medium', 'large'].includes(template.medallionSize))
  ) {
    issues.push({
      path: path + '.medallionSize',
      message: 'Размер статичного медальона должен быть small, medium или large',
    });
  }
}

export function validateRegionTemplate(
  template: PoiTemplateDefinition,
  bundle: InitialDataBundle,
  path: string,
  issues: ValidationIssue[],
): void {
  validateMarker(template, path, issues);
  if (template.movement) validateMovement(template.movement, path, issues);
  if (template.details) validatePoiDetails(template.details, bundle, path, issues);

  validateLevels(template, path, issues);
}

function validateFollowDistance(distance: number, path: string, issues: ValidationIssue[]) {
  if (!Number.isFinite(distance) || distance < 0 || distance > ESCORT_RULES.supportRadius) {
    issues.push({
      path: path + '.movement.followDistance',
      message:
        'Дистанция следования должна быть конечной и находиться в пределах радиуса поддержки',
    });
  }
}

function validateMovement(
  movement: PoiMovementDefinition,
  path: string,
  issues: ValidationIssue[],
): void {
  const { behavior } = movement;
  switch (behavior) {
    case 'stationary':
    case 'wander':
      break;
    case 'patrol':
      validatePatrolDefinition(movement, path, issues);
      break;
    case 'escort':
      validateFollowDistance(movement.followDistance, path, issues);
      break;
    case 'tradeRoute':
    case 'route':
      validateRouteDefinition(movement, path, issues);
      break;
    default:
      issues.push({
        path: path + '.movement.behavior',
        message: 'Неизвестное обычное поведение группы',
      });
  }
}

function validateRouteDefinition(
  movement: Extract<PoiMovementDefinition, { behavior: 'route' | 'tradeRoute' }>,
  path: string,
  issues: ValidationIssue[],
) {
  switch (movement.behavior) {
    case 'tradeRoute': {
      const { stopCandidates } = movement;
      if (!stopCandidates.length || new Set(stopCandidates).size !== stopCandidates.length)
        issues.push({
          path: path + '.movement.stopCandidates',
          message: 'Нужна хотя бы одна торговая остановка, без повторяющихся POI',
        });
      break;
    }
    case 'route':
      if (!movement.finish && movement.stops.length === 0)
        issues.push({
          path: path + '.movement.stops',
          message: 'Для маршрута без финиша нужна хотя бы одна остановка',
        });
      movement.stops.forEach(({ durationMinutes }, index) => {
        if (!Number.isInteger(durationMinutes) || durationMinutes < 0)
          issues.push({
            path: path + '.movement.stops.' + index + '.durationMinutes',
            message: 'Стоянка задаётся целым числом минут от нуля',
          });
      });
      break;
  }
}

function validatePatrolDefinition(
  { radius, anchor }: Extract<PoiMovementDefinition, { behavior: 'patrol' }>,
  path: string,
  issues: ValidationIssue[],
) {
  if (!Number.isFinite(radius) || radius < 0)
    issues.push({
      path: `${path}.movement.radius`,
      message: 'Радиус патруля должен быть конечным и неотрицательным',
    });
  if (!['point', 'poi', 'source'].includes(anchor?.type))
    issues.push({
      path: `${path}.movement.anchor`,
      message: 'Якорь патруля должен быть точкой, POI или базой source',
    });
}

function validateLevels(
  template: PoiTemplateDefinition,
  path: string,
  issues: ValidationIssue[],
): void {
  for (const [key, level] of Object.entries(template.regionLevelOverrides ?? {})) {
    if (!Number.isInteger(level) || level < REGION_LEVEL_MIN || level > REGION_LEVEL_MAX) {
      issues.push({
        path: `${path}.regionLevelOverrides.${key}`,
        message: `Override должен быть целым ${REGION_LEVEL_MIN}..${REGION_LEVEL_MAX}, получено ${level}`,
      });
    }
  }

  for (const [key, delta] of Object.entries(template.regionLevelModifiers ?? {})) {
    if (!Number.isInteger(delta)) {
      issues.push({
        path: `${path}.regionLevelModifiers.${key}`,
        message: `Modifier должен быть целой дельтой уровня, получено ${delta}`,
      });
    }
  }
}
