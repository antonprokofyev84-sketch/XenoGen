import { ACTION_DEFINITIONS } from '@/data/initial/actions';
import { worldDraft } from '@/state/gameSlices/world';
import type { StoreState } from '@/state/useGameState';
import { applyCurrentInteractionEffects } from '@/systems/effects/applyEffects';
import type { Rng } from '@/systems/rolls/rng';
import { defaultRng } from '@/systems/rolls/rng';
import type { ActionOutcome, ActionResult } from '@/types/action.types';

import { buildActionContext } from './actionContext';
import type { ResolvedActionCost } from './actionCosts';
import { payResolvedCost } from './actionCosts';
import { countExecution } from './dailyMemory';
import { executePendingTransition } from './executeTransition';
import {
  appendNarrative,
  finishInteractionStep,
  scheduleForceExitIfTense,
} from './interactionState';
import { runCheck, selectOutcome } from './outcomes';

/**
 * Попытка целиком оплачена до публикации результата, включая cost.time.
 * Только transition (со своей длительностью) может ждать продолжения.
 *
 * Порядок зафиксирован контрактом:
 *
 * 1. списать проверенную командой стоимость и засчитать начатую попытку;
 * 2. выполнить `check` и выбрать результат;
 * 3. применить `effects` и собрать текущую порцию narrative **исходного** контекста;
 * 4. провести cost.time и мировые последствия;
 * 5. исполнить transition сразу либо после подтверждения текста результата.
 *
 * Эффекты самого Action завершаются до общих последствий перемещения и
 * изменения времени. Команда до вызова проверяет доступность Action.
 */

export function performAction(
  state: StoreState,
  actionId: string,
  cost: ResolvedActionCost,
  rng: Rng = defaultRng,
): void {
  // Публичная команда уже проверила, что текущий interaction принимает этот Action.
  const interaction = state.interactionSlice.currentInteraction!;
  const action = ACTION_DEFINITIONS[actionId];

  payResolvedCost(state, cost);
  countExecution(state, 'actions', actionId, action.executionLimit);

  // Функции check, весов и effects читают состояние уже после аванса.
  const actionContext = buildActionContext(state);

  // 2. Проверка и выбор результата.
  let outcome: ActionOutcome;
  if (action.check) {
    const succeeded = runCheck(state, action.check, actionContext, rng);
    outcome = succeeded ? action.check.onSuccess : action.check.onFail;
  } else {
    outcome = action.result;
  }

  const result: ActionResult | undefined = selectOutcome(outcome, actionContext, rng);

  if (!result) {
    console.warn(`performAction: Action "${actionId}" не выбрал результат`);
    return;
  }

  // 3. Effects и narrative исходного контекста.
  applyCurrentInteractionEffects(state, result.effects);
  appendNarrative(state, result.narrative);
  if (result.effects?.some((effect) => effect.type === 'modifyTension')) {
    scheduleForceExitIfTense(state, rng);
  }

  if (result.transition) {
    state.interactionSlice.pendingTransition = { ...result.transition };
  }

  if (cost.time > 0) worldDraft.advanceTime(state, cost.time);

  if (interaction.currentEntry) return;
  continueInteraction(state, rng);
}

/** The public command archives currentEntry first. Runtime only advances the scenario. */
export function continueInteraction(state: StoreState, rng: Rng = defaultRng): void {
  const transition = state.interactionSlice.pendingTransition;
  if (transition) {
    executePendingTransition(state, rng);
  } else {
    finishInteractionStep(state, rng);
  }
}
