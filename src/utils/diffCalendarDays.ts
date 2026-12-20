// Сравниваем местные даты на равномерной шкале. Между местными полуночами
// при переводе часов может пройти 23 или 25 часов.
function calendarDay(time: number): number {
  const date = new Date(time);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
}

export function diffCalendarDays(fromTime: number, toTime: number): number {
  return calendarDay(toTime) - calendarDay(fromTime);
}
