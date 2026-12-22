import type { NumericComparison } from '@/types/common.types';

/** Границы включительные. При заданном exact проверяется равенство. */
export function matchesComparison(value: number, comparison: NumericComparison): boolean {
  if (comparison.exact !== undefined) return value === comparison.exact;
  if (comparison.min !== undefined && value < comparison.min) return false;
  if (comparison.max !== undefined && value > comparison.max) return false;
  return true;
}
