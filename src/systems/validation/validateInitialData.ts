/**
 * Точка входа для проверки начальных данных из data/initial/bundle.ts. Здесь
 * собираются ошибки по всем реестрам с путями к исходным записям. Правила описаны
 * в docs/new/validation-contract.md. Для строгой проверки в тестах вызывается
 * assertValidInitialData, для получения списка замечаний — validateInitialData.
 */
import { TIME_OF_DAY_IDS } from '@/constants';
import { REGION_BATTLE_RULES } from '@/data/region.rules';
import {
  validateActionsAndInterceptors,
  validateNarrative,
} from '@/systems/validation/validateActions';
import { validateExecutableSources } from '@/systems/validation/validateExecutableSources';
import { validateGroupReactions } from '@/systems/validation/validateGroupReactions';
import {
  validateDayPassRules,
  validateEffects,
  validateNpcId,
} from '@/systems/validation/validateInteractionRules';
import {
  validateRegionMaps,
  validateRegionTemplate,
} from '@/systems/validation/validateRegionMaps';
import {
  isPositiveInteger,
  isProbability,
  listSlotGroups,
} from '@/systems/validation/validationHelpers';
import type { ActionDefinitionMap } from '@/types/action.types';
import type { InitialCellList } from '@/types/cellContent.types';
import type { FactionDefinitionMap, FactionRelations } from '@/types/factions.types';
import type { FrameDefinition, FrameDefinitionMap } from '@/types/frame.types';
import type { GroupArchetypeMap } from '@/types/groupArchetype.types';
import type { InterceptorDefinitionMap } from '@/types/interceptor.types';
import { CURRENT_NPC_SPEAKER, isDialogueLine } from '@/types/narrativeBlock.types';
import type { NpcDefinitionMap } from '@/types/npcContent.types';
import type { InitialPartyPosition } from '@/types/party.types';
import type { InitialPoisByCell, PoiTemplateMap } from '@/types/poiContent.types';
import { POI_CATEGORIES } from '@/types/poiContent.types';
import type {
  QuestDefinitionMap,
  QuestStageDefinition,
  QuestTimeLimit,
} from '@/types/questContent.types';
import type { RegionMapDefinitionMap } from '@/types/region.types';

/** Одна ошибка в авторских данных. По path можно найти запись и поле в реестре. */
export interface ValidationIssue {
  /** Путь к проблемному месту, например `ACTION_DEFINITIONS.bob.ask.cost.items[0]`. */
  path: string;
  message: string;
}

/**
 * Реестры-справочники, существующие за пределами нового контракта.
 * Передаются множествами ID, чтобы валидатор не зависел от их формы.
 */
export interface ReferenceIdSets {
  itemIds: ReadonlySet<string>;
  enemyTypeIds: ReadonlySet<string>;
}

export interface InitialDataBundle {
  factions: FactionDefinitionMap;
  factionRelations: FactionRelations;
  groupArchetypes: GroupArchetypeMap;
  cells: InitialCellList;
  initialPartyPosition: InitialPartyPosition;
  regionMaps: RegionMapDefinitionMap;
  poisByCell: InitialPoisByCell;
  poiTemplates: PoiTemplateMap;
  npcs: NpcDefinitionMap;
  frames: FrameDefinitionMap;
  actions: ActionDefinitionMap;
  interceptors: InterceptorDefinitionMap;
  quests: QuestDefinitionMap;
  references: ReferenceIdSets;
}

// ============================================================
// Frame ID grammar
// ============================================================

/**
 * Проверяет грамматику `templateId[/slotId][:framePath]`.
 *
 * `/` отделяет slot от template и допустим один раз до первого `:`.
 * `:` отделяет локальный Frame от контекста и может повторяться внутри пути.
 */
export function validateFrameId(frameId: string): string | undefined {
  if (frameId.length === 0) {
    return 'FrameId пустой';
  }

  const [contextId, ...pathSegments] = frameId.split(':');

  if (contextId.length === 0) {
    return 'FrameId начинается с ":": контекст не указан';
  }

  if (pathSegments.some((segment) => segment.length === 0)) {
    return 'FrameId содержит пустой сегмент framePath';
  }

  const slotSeparatorCount = contextId.split('/').length - 1;

  if (slotSeparatorCount > 1) {
    return 'FrameId содержит более одного "/"';
  }

  if (contextId.split('/').some((segment) => segment.length === 0)) {
    return 'FrameId содержит пустой templateId или slotId';
  }

  if (pathSegments.some((segment) => segment.includes('/'))) {
    return 'FrameId содержит "/" внутри framePath';
  }

  return undefined;
}

// ============================================================
// Frames
// ============================================================

function validFrameTitle(title: string | undefined) {
  return title === undefined || (typeof title === 'string' && title.trim().length > 0);
}

function usesCurrentNpc(frame: FrameDefinition) {
  return (
    frame.npcDisplay === 'always' ||
    (frame.narrative ?? []).some(
      (block) => isDialogueLine(block) && block.speakerId === CURRENT_NPC_SPEAKER,
    )
  );
}

/** Система открывает корневую сцену без явного перехода из Action или Interceptor. */
function validateRootFrames(
  bundle: InitialDataBundle,
  spawned: ReadonlySet<string>,
  issues: ValidationIssue[],
): void {
  function requireFrame(frameId: string) {
    if (!Object.hasOwn(bundle.frames, frameId)) {
      issues.push({
        path: 'FRAME_DEFINITIONS.' + frameId,
        message: 'Отсутствует корневой Frame',
      });
    }
  }

  const { battlefieldTemplateId } = REGION_BATTLE_RULES;
  const battlefield = bundle.poiTemplates[battlefieldTemplateId];
  if (!battlefield || battlefield.movement) {
    issues.push({
      path: 'POI_TEMPLATES.' + battlefieldTemplateId,
      message: 'Для места битвы нужен шаблон статичного POI',
    });
  }

  const templateIds = new Set([battlefieldTemplateId, ...spawned]);
  for (const pois of Object.values(bundle.poisByCell)) {
    pois?.forEach(({ templateId }) => templateIds.add(templateId));
  }
  for (const id of templateIds) {
    const template = bundle.poiTemplates[id];
    if (!template) continue; // Отсутствие шаблона диагностируется у источника.
    requireFrame(id);
    for (const [, slots] of listSlotGroups(template.npcSlots)) {
      // Даже слот без кандидатов может получить персональное назначение.
      for (const slot of slots) requireFrame(id + '/' + slot.id);
    }
  }
}

function validateFrames(bundle: InitialDataBundle, issues: ValidationIssue[]): void {
  for (const [frameId, frame] of Object.entries<FrameDefinition>(bundle.frames)) {
    const path = `FRAME_DEFINITIONS.${frameId}`;
    if (!validFrameTitle(frame.title)) {
      issues.push({ path: `${path}.title`, message: 'title должен быть непустым текстом' });
    }
    const grammarError = validateFrameId(frameId);

    if (grammarError) {
      issues.push({ path, message: grammarError });
    }

    frame.actionIds?.forEach((actionId, index) => {
      if (!(actionId in bundle.actions)) {
        issues.push({
          path: `${path}.actionIds[${index}]`,
          message: `Неизвестный actionId "${actionId}"`,
        });
      }
    });

    validateNarrative(frame.narrative ?? [], `${path}.narrative`, issues);

    // NPC текущего контекста существует только у slot root и его Frames.
    if (usesCurrentNpc(frame) && !frameId.includes('/')) {
      issues.push({
        path,
        message:
          'Frame использует NPC текущего контекста ($npc либо npcDisplay: "always"), ' +
          'но его ID не относится к slot/NPC-контексту',
      });
    }
  }
}

// ============================================================
// Quests
// ============================================================

function validateQuestTimeLimit(
  timeLimit: QuestTimeLimit,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
): void {
  if (!isPositiveInteger(timeLimit.days)) {
    issues.push({
      path: `${path}.days`,
      message: `Должен быть положительным целым, получено ${timeLimit.days}`,
    });
  }

  validateEffects(timeLimit.onExpire, `${path}.onExpire`, bundle, issues, 'questTimer');
}

function validateStageTargets(
  stage: QuestStageDefinition,
  stagePath: string,
  knownTargets: ReadonlySet<string>,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
) {
  for (const [field, ids, registry, idType] of [
    ['actionIdsByTarget', stage.actionIdsByTarget, bundle.actions, 'actionId'],
    ['interceptorIdsByTarget', stage.interceptorIdsByTarget, bundle.interceptors, 'interceptorId'],
  ] as const) {
    const path = stagePath + '.' + field;
    for (const [targetId, refs] of Object.entries(ids ?? {})) {
      if (!knownTargets.has(targetId)) {
        issues.push({ path, message: `Неизвестный QuestTargetId "${targetId}"` });
      }
      refs?.forEach((id) => {
        if (!(id in registry))
          issues.push({
            path: path + '.' + targetId,
            message: `Неизвестный ${idType} "${id}"`,
          });
      });
    }
  }
}

function validateQuests(bundle: InitialDataBundle, issues: ValidationIssue[]): void {
  const knownTargets = new Set([
    ...Object.keys(bundle.npcs),
    ...Object.values(bundle.poisByCell)
      .flat()
      .map((poi) => poi?.id)
      .filter((id): id is string => id !== undefined),
  ]);

  for (const [questId, quest] of Object.entries(bundle.quests)) {
    const path = `QUEST_DEFINITIONS.${questId}`;

    if (!('initialStage' in quest.stages)) {
      issues.push({ path, message: 'Квест не содержит стадию "initialStage"' });
    }

    if (quest.timeLimit) {
      validateQuestTimeLimit(quest.timeLimit, `${path}.timeLimit`, bundle, issues);
    }

    for (const [stageId, stage] of Object.entries(quest.stages)) {
      const stagePath = `${path}.stages.${stageId}`;

      if (stage.timeLimit) {
        validateQuestTimeLimit(stage.timeLimit, `${stagePath}.timeLimit`, bundle, issues);
      }

      validateStageTargets(stage, stagePath, knownTargets, bundle, issues);
    }
  }
}

// ============================================================
// POI templates and slots
// ============================================================

function validateExecutableIds(
  source: Pick<PoiTemplateMap[string], 'actionIds' | 'interceptorIds'>,
  path: string,
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
): void {
  for (const id of source.actionIds ?? []) {
    if (!(id in bundle.actions))
      issues.push({ path: path + '.actionIds', message: `Неизвестный actionId "${id}"` });
  }
  for (const id of source.interceptorIds ?? []) {
    if (!(id in bundle.interceptors))
      issues.push({ path: path + '.interceptorIds', message: `Неизвестный interceptorId "${id}"` });
  }
}

/**
 * Во время проверки шаблонов собирает, какие отряды может отправить каждая база.
 * Дальше валидаторы групп и карт проверят их даже при отсутствии стартовых экземпляров.
 */
function validatePoiTemplates(bundle: InitialDataBundle, issues: ValidationIssue[]) {
  const groupsByBase = new Map<string, Set<string>>();
  for (const [templateId, template] of Object.entries(bundle.poiTemplates)) {
    const path = `POI_TEMPLATES.${templateId}`;
    validateRegionTemplate(template, bundle, path, issues);

    if (
      template.category !== undefined &&
      (template.movement || !POI_CATEGORIES.includes(template.category))
    ) {
      issues.push({
        path: `${path}.category`,
        message: 'Категорию из POI_CATEGORIES можно задать только статичному месту',
      });
    }

    if (template.schedule) {
      for (const timeOfDay of TIME_OF_DAY_IDS) {
        if (!(timeOfDay in template.schedule)) {
          issues.push({
            path: `${path}.schedule`,
            message: `Отсутствует time slot "${timeOfDay}"`,
          });
        }
      }
    }

    validateExecutableIds(template, path, bundle, issues);
    const groups = validateDayPassRules(template, path, bundle, issues);
    if (groups.size) groupsByBase.set(templateId, groups);
    validateTemplateSlots(bundle, templateId, issues);
  }

  validateWorkSlotCandidates(bundle, issues);
  return groupsByBase;
}

/**
 * Авторский кандидат допускается максимум в одном work slot мира.
 *
 * Глобальный resolved schedule резервирует работающего NPC за конкретным
 * рабочим местом, поэтому вторая работа сделала бы выбор зависимым от порядка
 * обхода данных. Персональные назначения игрока этим правилом не ограничены:
 * они перекрывают авторское членство.
 */
function validateWorkSlotCandidates(bundle: InitialDataBundle, issues: ValidationIssue[]): void {
  const workSlotPathByNpcId = new Map<string, string>();

  for (const [templateId, template] of Object.entries(bundle.poiTemplates)) {
    for (const slot of template.npcSlots?.work ?? []) {
      const path = `POI_TEMPLATES.${templateId}.npcSlots.work.${slot.id}`;

      for (const npcId of slot.candidateNpcIds) {
        const existingPath = workSlotPathByNpcId.get(npcId);

        if (existingPath !== undefined) {
          issues.push({
            path: `${path}.candidateNpcIds`,
            message: `NPC "${npcId}" уже является кандидатом work slot "${existingPath}"`,
          });
          continue;
        }

        workSlotPathByNpcId.set(npcId, path);
      }
    }
  }
}

function validateTemplateSlots(
  bundle: InitialDataBundle,
  templateId: string,
  issues: ValidationIssue[],
): void {
  const template = bundle.poiTemplates[templateId];
  const seenSlotIds = new Set<string>();

  for (const [groupName, slots] of listSlotGroups(template.npcSlots)) {
    slots.forEach((slot) => {
      const path = `POI_TEMPLATES.${templateId}.npcSlots.${groupName}.${slot.id}`;

      if (seenSlotIds.has(slot.id)) {
        issues.push({ path, message: `Дублирующийся SlotId "${slot.id}" внутри template` });
      }
      seenSlotIds.add(slot.id);

      if (slot.chance !== undefined && !isProbability(slot.chance)) {
        issues.push({
          path: `${path}.chance`,
          message: `Должен быть в диапазоне 0..1, получено ${slot.chance}`,
        });
      }

      slot.candidateNpcIds.forEach((npcId) =>
        validateNpcId(npcId, path + '.candidateNpcIds', bundle, issues),
      );
      validateExecutableIds(slot, path, bundle, issues);
    });
  }
}

// ============================================================
// NPCs
// ============================================================

function validateNpcs(bundle: InitialDataBundle, issues: ValidationIssue[]): void {
  for (const [npcId, npc] of Object.entries(bundle.npcs)) {
    const path = `NPC_DEFINITIONS.${npcId}`;

    if (npc.gender !== 'male' && npc.gender !== 'female') {
      issues.push({ path: `${path}.gender`, message: 'Обязательное поле: male или female' });
    }

    if (!Object.hasOwn(bundle.factions, npc.faction)) {
      issues.push({ path: `${path}.faction`, message: `Неизвестная фракция "${npc.faction}"` });
    }

    for (const timeOfDay of TIME_OF_DAY_IDS) {
      if (!(timeOfDay in npc.baseSchedule)) {
        issues.push({
          path: `${path}.baseSchedule`,
          message: `Отсутствует time slot "${timeOfDay}"`,
        });
      }
    }

    validateExecutableIds(npc, path, bundle, issues);
  }
}

// ============================================================
// Entry points
// ============================================================

/**
 * Проверяет связанный набор данных без запуска партии. Продолжает после найденных
 * ошибок, чтобы вернуть полный список за один вызов.
 */
export function validateInitialData(bundle: InitialDataBundle): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  // Для профилей достаточно знать виды будущих отрядов. Для координат и маршрутов
  // нужна ещё и конкретная база, из которой каждый отряд выйдет на карту.
  const groupsByBase = validatePoiTemplates(bundle, issues);
  const spawned = new Set([...groupsByBase.values()].flatMap((ids) => [...ids]));
  validateGroupReactions(bundle, spawned, issues);
  validateRegionMaps(bundle, groupsByBase, issues);
  validateNpcs(bundle, issues);
  validateRootFrames(bundle, spawned, issues);
  validateFrames(bundle, issues);
  validateActionsAndInterceptors(bundle, issues);
  validateQuests(bundle, issues);
  validateExecutableSources(bundle, groupsByBase, issues);

  return issues;
}

export function formatValidationIssues(issues: readonly ValidationIssue[]): string {
  return issues.map((issue) => `  ${issue.path}: ${issue.message}`).join('\n');
}

/** Бросает исключение с перечислением всех ошибок, если данные некорректны. */
export function assertValidInitialData(bundle: InitialDataBundle): void {
  const issues = validateInitialData(bundle);

  if (issues.length > 0) {
    throw new Error(
      `Initial data validation failed (${issues.length}):\n${formatValidationIssues(issues)}`,
    );
  }
}
