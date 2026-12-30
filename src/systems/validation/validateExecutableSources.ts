/**
 * Проверяет, откуда в одной сцене могут появиться действия и события входа.
 * Например, одно действие могут одновременно добавить место, собеседник и квест.
 * Здесь ищем такие совпадения и проверяем, доступны ли эффекты в этой сцене.
 */
import type { InitialDataBundle, ValidationIssue } from '@/systems/validation/validateInitialData';
import { collectOutcomes, listSlotGroups } from '@/systems/validation/validationHelpers';
import type { ActionResult } from '@/types/action.types';
import type { FrameDefinition } from '@/types/frame.types';
import { RESERVED_FRAME_NAMES } from '@/types/frame.types';
import type { GroupEffect } from '@/types/gameEffect.types';
import { isGroupEffect } from '@/types/gameEffect.types';
import type { InterceptorResult } from '@/types/interceptor.types';
import type { PoiTemplateDefinition } from '@/types/poiContent.types';

interface Source {
  path: string;
  definition: Pick<PoiTemplateDefinition, 'actionIds' | 'interceptorIds'> | undefined;
}

interface Executables {
  actions: Set<string>;
  interceptors: Set<string>;
}

/** Внутренние сцены предоставляют только свои действия, без источников root. */
function addFrameActions(actions: Set<string> | undefined, frame: FrameDefinition | undefined) {
  for (const id of frame?.actionIds ?? []) actions?.add(id);
}

function collectSources(
  sources: readonly Source[],
  field: 'actionIds' | 'interceptorIds',
  questRefs: readonly QuestExecutableRef[] = [],
) {
  const refsById = new Map<string, ExecutableSourceRef[]>();
  function add(id: string, ref: ExecutableSourceRef) {
    const refs = refsById.get(id) ?? [];
    refs.push(ref);
    refsById.set(id, refs);
  }
  for (const { path, definition } of sources) {
    for (const id of definition?.[field] ?? []) add(id, { source: path + '.' + field });
  }
  for (const ref of questRefs) add(ref.id, ref);
  return refsById;
}

/** Разные стадии одного квеста не могут одновременно добавить действие или событие. */
function hasSourceConflict(refs: ExecutableSourceRef[]): boolean {
  return refs.some((left, index) =>
    refs
      .slice(index + 1)
      .some(
        (right) =>
          left.questId === undefined ||
          left.questId !== right.questId ||
          left.stageId === right.stageId,
      ),
  );
}

/**
 * Собирает варианты для каждого места и отдельно для каждого возможного NPC
 * в его слотах. Привязка квеста к одному экземпляру места учитывается только у него.
 */
export function validateExecutableSources(
  bundle: InitialDataBundle,
  groupsByBase: ReadonlyMap<string, ReadonlySet<string>>,
  issues: ValidationIssue[],
): void {
  const questInterceptors = collectQuestExecutablesByTarget(bundle, 'interceptorIdsByTarget');
  const questActions = collectQuestExecutablesByTarget(bundle, 'actionIdsByTarget');
  const mapSites: Executables = { actions: new Set(), interceptors: new Set() };
  const interiors: Executables = { actions: new Set(), interceptors: new Set() };
  const groupsWithoutExits: Executables = { actions: new Set(), interceptors: new Set() };

  function validateContext(
    site: Executables | undefined,
    path: string,
    targetId: string | undefined,
    sources: Source[],
  ) {
    const actions = collectSources(
      sources,
      'actionIds',
      targetId === undefined ? [] : questActions.get(targetId),
    );
    const interceptors = collectSources(
      sources,
      'interceptorIds',
      targetId === undefined ? [] : questInterceptors.get(targetId),
    );
    for (const [kind, byId, available] of [
      ['Action', actions, site?.actions],
      ['Interceptor', interceptors, site?.interceptors],
    ] as const) {
      for (const [id, refs] of byId) {
        available?.add(id);
        if (hasSourceConflict(refs)) {
          issues.push({
            path,
            message: `${kind} "${id}" приходит из нескольких источников: ${refs.map((ref) => ref.source).join(', ')}`,
          });
        }
      }
    }
  }

  function validateTemplate(templateId: string, site: Executables | undefined, poiId?: string) {
    const template = bundle.poiTemplates[templateId];
    if (!template) return; // Неизвестный templateId диагностируется при проверке размещения.
    const templatePath = 'POI_TEMPLATES.' + templateId;
    const label = poiId === undefined ? templatePath : `POI-контекст "${poiId}"`;
    validateContext(site, label, poiId, [
      { path: 'FRAME_DEFINITIONS.' + templateId, definition: bundle.frames[templateId] },
      { path: templatePath, definition: template },
    ]);
    // Каждый кандидат может занять слот и добавить собственные действия и события.
    for (const [, slots] of listSlotGroups(template.npcSlots)) {
      for (const slot of slots) {
        const frameId = templateId + '/' + slot.id;
        // Система открывает forceExit отдельно от root при высоком напряжении.
        addFrameActions(
          site?.actions,
          bundle.frames[frameId + ':' + RESERVED_FRAME_NAMES.forceExit],
        );
        for (const npcId of slot.candidateNpcIds) {
          validateContext(
            site,
            `slot-контекст "${poiId ?? templateId}/${slot.id}" @ occupant "${npcId}"`,
            npcId,
            [
              { path: 'FRAME_DEFINITIONS.' + frameId, definition: bundle.frames[frameId] },
              { path: `${templatePath}.npcSlots.${slot.id}`, definition: slot },
              { path: 'NPC_DEFINITIONS.' + npcId, definition: bundle.npcs[npcId] },
            ],
          );
        }
      }
    }
  }

  const unplaced = new Set(Object.keys(bundle.poiTemplates));
  const spawnedWithoutExits = new Set<string>();
  for (const [cellId, pois] of Object.entries(bundle.poisByCell)) {
    const groupSite = bundle.regionMaps[cellId]?.exits?.length ? undefined : groupsWithoutExits;
    for (const poi of pois ?? []) {
      unplaced.delete(poi.templateId);
      const place = poi.regionPosition ? mapSites : interiors;
      const site = bundle.poiTemplates[poi.templateId]?.movement ? groupSite : place;
      validateTemplate(poi.templateId, site, poi.id);
      if (groupSite)
        for (const id of groupsByBase.get(poi.templateId) ?? []) spawnedWithoutExits.add(id);
    }
  }
  // Динамическое место (например, поле боя) не имеет начального PoiId для квестовых привязок.
  for (const id of spawnedWithoutExits) {
    unplaced.delete(id);
    validateTemplate(id, groupsWithoutExits);
  }
  for (const id of unplaced)
    validateTemplate(id, bundle.poiTemplates[id].movement ? undefined : mapSites);
  validateSiteEffects(bundle, issues, mapSites, 'mapSite');
  validateSiteEffects(bundle, issues, interiors, 'interior');
  validateSiteEffects(bundle, issues, groupsWithoutExits, 'groupWithoutExit');
}

/** Проверяет эффекты в контексте встречи, включая переходы во внутренние сцены. */
function validateSiteEffects(
  bundle: InitialDataBundle,
  issues: ValidationIssue[],
  { actions, interceptors }: Executables,
  site: 'mapSite' | 'interior' | 'groupWithoutExit',
): void {
  function checkGroupEffect({ type }: GroupEffect, path: string) {
    if (site === 'groupWithoutExit') {
      if (type === 'leaveRegion')
        issues.push({ path, message: 'Для leaveRegion нужен выход из региона' });
      return;
    }
    switch (type) {
      case 'startGroupBattle':
      case 'groupReprieve':
        if (site === 'interior')
          issues.push({ path, message: type + ' требует объект на карте региона' });
        break;
      case 'leaveRegion':
      case 'noticePlayer':
      case 'setGroupReaction':
        issues.push({ path, message: type + ' доступен только в контексте мобильной группы' });
    }
  }

  function checkResult(result: ActionResult | InterceptorResult, path: string) {
    for (const effect of result.effects ?? []) {
      if (isGroupEffect(effect)) checkGroupEffect(effect, path);
    }
    const target = result.transition;
    if (target?.type === 'frame') addFrameActions(actions, bundle.frames[target.frameId]);
  }
  for (const id of interceptors) {
    const definition = bundle.interceptors[id];
    if (!definition) continue;
    for (const result of collectOutcomes(definition)) {
      checkResult(result, 'INTERCEPTOR_DEFINITIONS.' + id);
    }
  }
  // Итератор Set посещает добавленные ID один раз, в том числе при циклах переходов.
  for (const id of actions) {
    const definition = bundle.actions[id];
    if (!definition) continue;
    for (const outcome of collectOutcomes(definition)) {
      const results = Array.isArray(outcome) ? outcome.map((entry) => entry.result) : [outcome];
      for (const result of results) checkResult(result, 'ACTION_DEFINITIONS.' + id);
    }
  }
}

interface ExecutableSourceRef {
  source: string;
  questId?: string;
  stageId?: string;
}

interface QuestExecutableRef extends ExecutableSourceRef {
  id: string;
}

/** Индекс авторских привязок; stageId сохраняется для проверки совместимости источников. */
function collectQuestExecutablesByTarget(
  bundle: InitialDataBundle,
  field: 'actionIdsByTarget' | 'interceptorIdsByTarget',
): Map<string, QuestExecutableRef[]> {
  const byTarget = new Map<string, QuestExecutableRef[]>();

  for (const [questId, quest] of Object.entries(bundle.quests)) {
    for (const [stageId, stage] of Object.entries(quest.stages)) {
      for (const [targetId, ids] of Object.entries(stage[field] ?? {})) {
        for (const id of ids ?? []) {
          const source = `QUEST_DEFINITIONS.${questId}.stages.${stageId}.${field}.${targetId}`;
          const ref = { id, source, questId, stageId };
          const existing = byTarget.get(targetId);

          if (existing) {
            existing.push(ref);
          } else {
            byTarget.set(targetId, [ref]);
          }
        }
      }
    }
  }

  return byTarget;
}
