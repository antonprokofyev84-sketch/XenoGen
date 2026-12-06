import type { StoreState } from '@/state/useGameState';
import { resolveActionCost, resolveCostShortages } from '@/systems/interaction/actionCosts';
import type { CostShortage, ResolvedActionCost } from '@/systems/interaction/actionCosts';
import { evaluateCondition, evaluateConditions } from '@/systems/interaction/conditions';
import { readExecutionMemory, resolveExecutionLimits } from '@/systems/interaction/dailyMemory';
import type { ActionContext, ActionDefinition } from '@/types/action.types';
import type { ActionCondition } from '@/types/condition.types';
import type { ActionId } from '@/types/ids.types';

export interface ActionAvailability {
  requirements: { condition: ActionCondition; isMet: boolean }[];
  cost: ResolvedActionCost;
  shortages: CostShortage[];
  remainingPerDay?: number;
  remainingTotal?: number;
  isLimitReached: boolean;
  isDisabled: boolean;
}

/** Скрытый Action возвращает null. Дневной бросок уже подготовлен runtime. */
export function resolveActionAvailability(
  state: StoreState,
  actionId: ActionId,
  action: ActionDefinition,
  actionContext: ActionContext,
): ActionAvailability | null {
  if (!evaluateConditions(state, action.conditions, actionContext)) return null;

  const memory = readExecutionMemory(state, 'actions', actionId);
  if (memory.appeared === false) return null;

  const limits = resolveExecutionLimits(memory, action.executionLimit);
  const requirements = (action.requirements ?? []).map((condition) => ({
    condition,
    isMet: evaluateCondition(state, condition, actionContext),
  }));
  const cost = resolveActionCost(action.cost, actionContext);
  const shortages = resolveCostShortages(state, cost);

  return {
    requirements,
    cost,
    shortages,
    ...limits,
    isDisabled:
      limits.isLimitReached ||
      requirements.some((requirement) => !requirement.isMet) ||
      shortages.length > 0,
  };
}
