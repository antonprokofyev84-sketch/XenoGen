/**
 * Превращает начальные данные в изменяемые узлы мира. createInitialWorld создаёт
 * дерево при старте партии. Та же функция createPoiNode нужна позже, когда база
 * отправляет новый отряд или с карты в мир попадает место битвы.
 */
import { FACTION_DEFINITIONS } from '@/data/initial/factions';
import { REGION_MAP_DEFINITIONS } from '@/data/initial/regions';
import { generateCaravanRoute } from '@/systems/region/caravanRoute';
import { resolveGroupCharacteristics } from '@/systems/region/groupCharacteristics';
import { createGroupGoal } from '@/systems/region/groupGoal';
import { pickOne } from '@/systems/rolls/rng';
import { resolvePoiRegionLevels } from '@/systems/world/regionLevels';
import type { InitialCell, InitialCellDetails, InitialCellList } from '@/types/cellContent.types';
import type { CellId } from '@/types/ids.types';
import type {
  InitialPoi,
  InitialPoiDetails,
  InitialPoisByCell,
  PoiPopulationDefinition,
  PoiTemplateDefinition,
  PoiTemplateMap,
} from '@/types/poiContent.types';
import type { PoiMovementDefinition, PoiPopulation } from '@/types/region.types';
import type {
  CellDetails,
  CellNode,
  NonCellPoiNode,
  PoiDetails,
  WorldNodesById,
  WorldPoiData,
} from '@/types/worldNode.types';

import { parseCellId } from './cellId';

/**
 * Значения по умолчанию дополняют авторские данные при создании узла. После этого
 * игровые системы могут, например, увеличивать visitedTimes без проверки на отсутствие.
 */

export const DEFAULT_CELL_STATE: Pick<CellDetails, 'visitedTimes' | 'lastTimeVisited'> = {
  visitedTimes: 0,
  lastTimeVisited: null,
};

export const DEFAULT_POI_DETAILS: Omit<PoiDetails, 'faction'> = {
  discoveryState: 'hidden',
  discoveryDifficulty: 0,
  // Отсутствие у POI означает «постоянный», в отличие от клетки.
  lifetimeDaysLeft: null,
  visitedTimes: 0,
  lastTimeVisited: null,
};

function applyEntryRestrictions(details: PoiDetails, placement: InitialPoiDetails): void {
  // Флаги блокировки входа хранятся только во «включённом» состоянии.
  if (placement.isEntryDisabled === true) {
    details.isEntryDisabled = true;
  }

  if (placement.entryDisabledDaysLeft !== undefined) {
    details.entryDisabledDaysLeft = placement.entryDisabledDaysLeft;
  }
}

/**
 * Порядок сборки важен: сначала runtime-дефолты, затем авторские значения,
 * и только потом координаты, которые всегда вычисляются из `id`.
 */
export function normalizeCellDetails(cellId: CellId, details: InitialCellDetails): CellDetails {
  const { col, row } = parseCellId(cellId);

  return {
    ...DEFAULT_CELL_STATE,
    ...details,
    regionParameters: { ...details.regionParameters },
    col,
    row,
  };
}

export function createCellNode(initialCell: InitialCell): CellNode {
  return {
    id: initialCell.id,
    parentId: null,
    rootCellId: initialCell.id,
    childPoiIds: [],
    details: normalizeCellDetails(initialCell.id, initialCell.details),
  };
}

/** Общий порядок наследования для проверок размещения и создания экземпляра. */
export function resolvePoiTemplateDetails(
  placement: InitialPoiDetails,
  template: PoiTemplateDefinition | undefined,
) {
  const defaults = template?.details ?? {};
  // undefined наследует значение шаблона, а явный null делает место бессрочным.
  const {
    faction = defaults.faction,
    discoveryDifficulty = defaults.discoveryDifficulty,
    lifetimeDaysLeft = defaults.lifetimeDaysLeft,
  } = placement;
  return { faction, discoveryDifficulty, lifetimeDaysLeft };
}

/** Если сложность обнаружения нигде не указана, у группы используем её скрытность. */
export function normalizePoiDetails(
  placement: InitialPoiDetails,
  template: PoiTemplateDefinition | undefined,
  defaultDifficulty = 0,
): PoiDetails {
  const { faction, discoveryDifficulty, lifetimeDaysLeft } = resolvePoiTemplateDetails(
    placement,
    template,
  );
  const details: PoiDetails = {
    discoveryState: placement.discoveryState ?? DEFAULT_POI_DETAILS.discoveryState,
    discoveryDifficulty: discoveryDifficulty ?? defaultDifficulty,
    lifetimeDaysLeft: lifetimeDaysLeft ?? DEFAULT_POI_DETAILS.lifetimeDaysLeft,
    visitedTimes: placement.visitedTimes ?? DEFAULT_POI_DETAILS.visitedTimes,
    lastTimeVisited: placement.lastTimeVisited ?? DEFAULT_POI_DETAILS.lastTimeVisited,
  };

  if (faction !== undefined) details.faction = faction;

  applyEntryRestrictions(details, placement);
  return details;
}

function createPopulation(definition: PoiPopulationDefinition, size?: number): PoiPopulation {
  // Для размещения валидатор требует headcount, для отправки размер задаёт база.
  const headcount = size ?? definition.headcount!;
  return { headcount, maxHeadcount: definition.maxHeadcount ?? headcount };
}

/**
 * Отряд появляется рядом с базой в дереве клетки и получает её координаты.
 * shelterId связывает его с гарнизоном для пополнения. Эту же расстановку
 * использует валидатор до запуска игры.
 */
export function groupPlacementAtBase(
  base: Pick<InitialPoi, 'id' | 'parentId' | 'regionPosition'>,
  id: string,
  templateId: string,
): InitialPoi {
  return {
    id,
    templateId,
    parentId: base.parentId,
    shelterId: base.id,
    regionPosition: base.regionPosition,
    details: {},
  };
}

/** Торговый рейс формируется один раз, когда известны карта и точка въезда. */
function initialGroupGoal(
  { regionPosition, shelterId }: InitialPoi,
  cellId: CellId,
  movement: PoiMovementDefinition,
) {
  if (movement.behavior !== 'tradeRoute') return createGroupGoal(movement, shelterId);

  // Валидатор требует у торгового рейса позицию у одного из выходов этой карты.
  const exits = REGION_MAP_DEFINITIONS[cellId]!.exits!;
  return generateCaravanRoute(regionPosition!, exits, movement.stopCandidates);
}

/**
 * Создаёт экземпляр без привязки к списку детей. Для мобильного POI сразу
 * фиксируем уровни, численность и первую задачу. Изменения параметров клетки
 * в следующие дни не должны менять характеристики уже отправленного отряда.
 */
export function createPoiNode(
  initialPoi: InitialPoi,
  rootCell: CellNode,
  template: PoiTemplateDefinition | undefined,
  groupSize?: number,
): NonCellPoiNode {
  let instance: WorldPoiData = {};
  let stealth = 0;
  if (template?.movement) {
    const regionLevelOverrides = resolvePoiRegionLevels(rootCell, template, null);
    const characteristics = resolveGroupCharacteristics(template.archetypeId, regionLevelOverrides);
    stealth = characteristics.stealth;
    instance = {
      population: createPopulation(template.population, groupSize),
      regionLevelOverrides,
      group: {
        shelterId: initialPoi.shelterId,
        stamina: characteristics.maxStamina,
        longTermGoal: initialGroupGoal(initialPoi, rootCell.id, template.movement),
        awareness: {
          observations: {},
          maneuver: { type: 'ordinary' },
        },
      },
    };
  } else if (template?.population) {
    instance.population = createPopulation(template.population);
  }
  const node: NonCellPoiNode = {
    ...instance,
    id: initialPoi.id,
    parentId: initialPoi.parentId,
    rootCellId: rootCell.id,
    templateId: initialPoi.templateId,
    childPoiIds: [],
    details: normalizePoiDetails(initialPoi.details, template, stealth),
  };
  if (initialPoi.mercenaryFactions) {
    // Валидатор требует непустой список. Выбор принадлежит экземпляру на весь рейс.
    node.details.faction = pickOne(initialPoi.mercenaryFactions);
  }

  if (initialPoi.regionPosition !== undefined) {
    node.regionPosition = { ...initialPoi.regionPosition };
  }

  // Расписание копируется, чтобы runtime-изменения не мутировали template.
  if (template?.schedule) {
    node.schedule = { ...template.schedule };
  }

  return node;
}

/**
 * Двухпроходная инициализация мира.
 *
 * 1. Создать все клетки и все POI; `rootCellId` берётся из ключа группы.
 * 2. Добавить каждый POI в `childPoiIds` его непосредственного родителя.
 *
 * Порядок POI внутри массива не важен: связи строятся вторым проходом.
 * В `childPoiIds` попадают только непосредственные дети.
 */
export function createInitialWorld(
  cells: InitialCellList,
  poisByCell: InitialPoisByCell,
  templates: PoiTemplateMap,
): WorldNodesById {
  const nodesById: WorldNodesById = {};

  // Проход 1: создание узлов.
  for (const cell of cells) {
    nodesById[cell.id] = createCellNode(cell);
  }

  const createdPois: NonCellPoiNode[] = [];

  for (const [rootCellId, pois] of Object.entries(poisByCell)) {
    for (const initialPoi of pois ?? []) {
      const node = createPoiNode(
        initialPoi,
        nodesById[rootCellId] as CellNode,
        templates[initialPoi.templateId],
      );
      nodesById[node.id] = node;
      createdPois.push(node);
    }
  }

  // Все POI уже созданы, в том числе наниматели, объявленные после охраны.
  for (const node of createdPois) {
    linkPoi(nodesById, node);
  }

  return nodesById;
}

/**
 * Включает узел в список детей родителя. К этому моменту уже можно найти караван
 * по ID и запомнить фракцию нанимателя для наёмной охраны.
 */
export function linkPoi(nodesById: WorldNodesById, node: NonCellPoiNode): void {
  const parent = nodesById[node.parentId];
  if (!parent) {
    throw new Error(`POI "${node.id}" references a missing parent: "${node.parentId}"`);
  }
  parent.childPoiIds.push(node.id);
  // Валидатор требует существующую фракцию у каждого отряда сопровождения.
  if (
    node.group?.longTermGoal.type === 'escort' &&
    FACTION_DEFINITIONS[node.details.faction!].isMercenary
  ) {
    const employer = nodesById[node.group.longTermGoal.escortTargetId] as NonCellPoiNode;
    node.group.employerFactionId = employer.details.faction;
  }
}
