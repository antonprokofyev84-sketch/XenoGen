/**
 * Собирает для PoiView видимые действия и переходы по текущей сцене. Список заново
 * вычисляется из состояния мира, поэтому закрытие помещения, появление нового NPC
 * или смена стадии квеста могут изменить меню.
 */
import { ACTION_DEFINITIONS } from '@/data/initial/actions';
import type { StoreState } from '@/state/useGameState';
import { resolveActionAvailability } from '@/systems/interaction/actionAvailability';
import { resolveActionPresentation } from '@/systems/interaction/actionPresentation';
import type { UiAction } from '@/systems/interaction/actionPresentation';
import { t } from '@/systems/text/i18n';
import { resolvePoiDisplayName } from '@/systems/world/locationPresentation';
import type { PoiEntryBlockReason } from '@/systems/world/poiEntry';
import { resolvePoiEntryBlock } from '@/systems/world/poiEntry';
import type { ActionCategory } from '@/types/action.types';
import type { ActionId, PoiId } from '@/types/ids.types';
import { isNpcContext } from '@/types/interactionRuntime.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';

import { buildActionContext } from './actionContext';
import { listCurrentActionSources } from './actionSources';
import { isAtRoot } from './interactionState';

/**
 * Переход из текущего места. Заблокированный вход можно показать с причиной,
 * а скрытые и удаляемые места исключаются из списка.
 */
export interface UiPoiTransition {
  poiId: PoiId;
  label: string;
  /** `parent` — возврат наружу, `child` — вход в дочерний POI. */
  direction: 'parent' | 'child';
  isDisabled: boolean;
  blockReason?: PoiEntryBlockReason;
}

export interface ResolvedInteractionOptions {
  actions: {
    frame: UiAction[];
    poi: UiAction[];
    slot: UiAction[];
    personal: UiAction[];
    quest: UiAction[];
  };
  navigation: {
    /** Выход из slot в текущий POI; есть только в slot/NPC-контексте. */
    canReturnToPoi: boolean;
    poiTransitions: UiPoiTransition[];
  };
}

const emptyNavigation = (): ResolvedInteractionOptions['navigation'] => ({
  canReturnToPoi: false,
  poiTransitions: [],
});

/**
 * В начале разговора можно вернуться к месту. Из корневой сцены места можно выйти
 * к родителю или войти в известную комнату. Из внутренней сцены выход задаёт автор
 * через действие.
 */
export function resolveInteractionNavigation(
  state: StoreState,
): ResolvedInteractionOptions['navigation'] {
  const interaction = state.interactionSlice.currentInteraction;
  if (!interaction || !isAtRoot(state)) return emptyNavigation();

  if (isNpcContext(interaction)) {
    return {
      canReturnToPoi: true,
      poiTransitions: [],
    };
  }

  const poi = state.poiSlice.pois[interaction.poiId] as NonCellPoiNode;
  const poiTransitions: UiPoiTransition[] = [
    {
      poiId: poi.parentId,
      label: t('interactionUi.leave'),
      direction: 'parent',
      isDisabled: false,
    },
  ];

  for (const childId of poi.childPoiIds) {
    const child = state.poiSlice.pois[childId] as NonCellPoiNode;
    // pendingRemoval полностью исключает новый вход, а не показывает disabled.
    if (child.pendingRemoval || child.details.discoveryState !== 'revealed') {
      continue;
    }

    const blockReason = resolvePoiEntryBlock(state, childId);
    poiTransitions.push({
      poiId: childId,
      label: resolvePoiDisplayName(child.templateId),
      direction: 'child',
      isDisabled: blockReason !== undefined,
      ...(blockReason ? { blockReason } : {}),
    });
  }

  return { canReturnToPoi: false, poiTransitions };
}

/**
 * Использует один контекст для действий сцены, места, роли, конкретного собеседника
 * и квестов. Деление на группы сохраняет порядок показа в интерфейсе.
 */
export function resolveInteractionOptions(state: StoreState): ResolvedInteractionOptions {
  if (!state.interactionSlice.currentInteraction) {
    return {
      actions: { frame: [], poi: [], slot: [], personal: [], quest: [] },
      navigation: emptyNavigation(),
    };
  }

  const context = buildActionContext(state);
  const sources = listCurrentActionSources(state);

  function visibleActions(ids: readonly ActionId[], category?: ActionCategory) {
    const options: UiAction[] = [];
    for (const id of ids) {
      const action = ACTION_DEFINITIONS[id];
      const availability = resolveActionAvailability(state, id, action, context);
      if (availability) options.push(resolveActionPresentation(id, action, availability, category));
    }
    return options;
  }

  return {
    actions: {
      frame: visibleActions(sources.frame),
      poi: visibleActions(sources.poi),
      slot: visibleActions(sources.slot),
      personal: visibleActions(sources.personal),
      quest: visibleActions(sources.quest, 'quest'),
    },
    navigation: resolveInteractionNavigation(state),
  };
}
