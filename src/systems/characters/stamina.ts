/**
 * Общие правила выносливости персонажей партии в мире и в лагере на карте.
 * Восстановление считается по игровым минутам, включая неполные. Дробные значения
 * нужны, чтобы короткие шаги отдыха давали тот же результат, что один длинный.
 */
import { STAMINA_RECOVERY_PER_HOUR } from '@/constants';

/** Усталость может опустить запас ниже нуля. Отдых сначала покрывает этот дефицит. */
export const MIN_STAMINA = -100;

export function applyStaminaDelta(stamina: number, delta: number, maximum: number): number {
  return Math.max(MIN_STAMINA, Math.min(stamina + delta, maximum));
}

export function restingStaminaRecovery(minutes: number): number {
  return (minutes * STAMINA_RECOVERY_PER_HOUR) / 60;
}

/** Сон заканчивается в 07:00 следующего календарного дня, в том числе до рассвета. */
export function nextSleepEnd(time: number): number {
  const end = new Date(time);
  end.setDate(end.getDate() + 1);
  end.setHours(7, 0, 0, 0);
  return end.getTime();
}
