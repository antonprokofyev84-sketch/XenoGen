import { useGameState } from '@/state/useGameState';
import { getNextTimeOfDayStart } from '@/utils/timeOfDay';

export function advanceToNextDay(): void {
  const { currentTime, actions } = useGameState.getState().world;
  const nextDay = getNextTimeOfDayStart(currentTime, 'late_night');
  actions.changeTime((nextDay - currentTime) / 60_000);
}
