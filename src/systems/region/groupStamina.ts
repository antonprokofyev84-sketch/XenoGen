import {
  NPC_REST_RECOVERY_PER_MINUTE,
  NPC_RUN_STAMINA_PER_MINUTE,
  NPC_SLOW_RECOVERY_PER_MINUTE,
} from '@/data/region.rules';
import type { GroupMovement } from '@/systems/region/groupMovement';
import { npcRunFloor } from '@/systems/region/travelPace';

const staminaRates = {
  run: -NPC_RUN_STAMINA_PER_MINUTE,
  slow: NPC_SLOW_RECOVERY_PER_MINUTE,
  rest: NPC_REST_RECOVERY_PER_MINUTE,
  normal: 0,
};

/**
 * Учитываем только прошедшее время по темпу начала участка. Даже если запас
 * закончился посреди тика, скорость изменится при следующем выборе курса.
 */
export function advanceGroupStamina({ pois, paths }: GroupMovement, minutes: number) {
  for (const id in pois) {
    const { group } = pois[id];
    if (!group) continue;
    // У собеседника нет участка движения, он восстанавливается на месте.
    const pace = paths[id]?.pace ?? 'rest';
    const rate = staminaRates[pace];
    if (rate === 0) continue;
    const limit = pace === 'run' ? npcRunFloor(group) : group.maxStamina;
    const next = group.stamina + rate * minutes;
    group.stamina = rate > 0 ? Math.min(next, limit) : Math.max(next, limit);
    // Погрешность сложения дробных минут не должна продлевать темп ещё на тик.
    if (Math.abs(group.stamina - limit) < 1e-9) group.stamina = limit;
  }
}
