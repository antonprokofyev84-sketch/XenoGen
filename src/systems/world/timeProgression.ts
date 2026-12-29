import { diffCalendarDays } from '@/utils/diffCalendarDays';
import { resolveTimeSlotIndex } from '@/utils/timeOfDay';

export type TimeAdvanceResult = {
  newTime: number;
  daysPassed: number;
  oldTimeSlotIndex: number;
  newTimeSlotIndex: number;
};

const MINUTE_MS = 60 * 1000;

/** Команда должна продвинуть часы хотя бы на миллисекунду в пределах календаря. */
export function isValidTimeAdvance(currentTime: number, minutes: number): boolean {
  const delta = minutesToMs(minutes);
  return delta > 0 && Number.isFinite(new Date(currentTime + delta).getTime());
}

export function advanceWorldTime(oldTime: number, minutes: number): TimeAdvanceResult {
  const safeMinutes = Number.isFinite(minutes) ? minutes : 0;
  const deltaMs = Math.round(safeMinutes * MINUTE_MS);
  const newTime = oldTime + deltaMs;

  return {
    newTime,
    daysPassed: Math.max(0, diffCalendarDays(oldTime, newTime)),
    oldTimeSlotIndex: resolveTimeSlotIndex(oldTime),
    newTimeSlotIndex: resolveTimeSlotIndex(newTime),
  };
}

export function minutesToMs(minutes: number): number {
  return Math.round(minutes * MINUTE_MS);
}
