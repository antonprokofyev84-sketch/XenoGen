/** Строго следующая отметка мировых часов. При возобновлении текущий тик уже учтён. */
export function nextRegionTick(time: number, intervalMinutes: number): number {
  const interval = intervalMinutes * 60_000;
  return (Math.floor(Math.round(time) / interval) + 1) * interval;
}
