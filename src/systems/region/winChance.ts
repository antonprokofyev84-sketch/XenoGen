import type { GroupComposition } from '@/types/groupReaction.types';

const accuracyTilt = 2 - Math.sqrt(3);

function totals(groups: readonly GroupComposition[]) {
  let power = 0;
  let squares = 0;
  for (const { headcount, fighterPower } of groups) {
    const strength = headcount * fighterPower;
    power += strength;
    squares += strength * fighterPower;
  }
  return { groups, power, squares };
}

/** Средний избыток урона последнего попадания с весами по силе отрядов. */
function excess(health: number, shooters: ReturnType<typeof totals>) {
  let sum = 0;
  for (const { headcount, fighterPower } of shooters.groups) {
    // Малый допуск защищает целую границу ceil при дробной силе бойца.
    const hits = Math.ceil(health / fighterPower - 1e-10);
    sum += headcount * fighterPower * (hits * fighterPower - health);
  }
  return sum / shooters.power;
}

/**
 * Номинальный шанс победы первой стороны в процентах. Точность скрыта от NPC
 * и фиксируется на весь бой, поэтому усредняем три исхода боя. При взаимной
 * гибели никто не победил, шанс второй стороны вычисляется отдельно.
 */
export function winChance(
  ours: readonly GroupComposition[],
  enemy: readonly GroupComposition[],
): number {
  const a = totals(ours);
  const b = totals(enemy);
  if (a.power <= 0) return 0;
  if (b.power <= 0) return 100;

  const total = a.power + b.power;
  const scale = Math.sqrt(a.squares + b.squares);
  const n = (total / scale) ** 2;
  const t = (4 * Math.sqrt(a.squares * b.squares)) / total ** 2;
  const powerGap = a.squares / a.power - b.squares / b.power;
  const excessGap = excess(a.power, b) - excess(b.power, a);
  const bias = 0.3 * ((1 - t) * powerGap + t * excessGap);

  function chance(s: -1 | 0 | 1) {
    const x = (a.power - b.power + bias + s * accuracyTilt * total) / scale;
    const bonus = 0.075 * s * s;
    const slope = 3.105 + bonus + 0.6 * x * x + (1 / n - 0.67) / n;
    const shift = s * (0.4 - 0.725 / n - 0.34 * x * x) - (0.55 - bonus) / n;
    return 100 / (1 + Math.exp(-(x * slope + shift / Math.sqrt(n))));
  }

  return (chance(1) + 2 * chance(0) + chance(-1)) / 4;
}
