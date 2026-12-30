import { TIME_OF_DAY_IDS } from '@/constants';
import { getNextTimeOfDayStart } from '@/utils/timeOfDay';

/** При смене периода суток мир обновляет расписания, а в полночь проводит дневные события. */
export function nextTimeBoundary(time: number): number {
  return Math.min(...TIME_OF_DAY_IDS.map((slot) => getNextTimeOfDayStart(time, slot)));
}

/** Строго следующая отметка мировых часов. При возобновлении текущий тик уже учтён. */
export function nextRegionTick(time: number, intervalMinutes: number): number {
  const interval = intervalMinutes * 60_000;
  return (Math.floor(Math.round(time) / interval) + 1) * interval;
}
