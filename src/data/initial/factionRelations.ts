/**
 * Как одна фракция NPC относится к другой. Строка принадлежит наблюдателю,
 * столбец — цели. Например, рейдеры оценивают мусорщиков на −60, а те их на −70.
 * Вместо наёмников подставляется фракция нанимателя. Для игрока используется
 * его текущая репутация из стора.
 */
import type { FactionRelations } from '@/types/factions.types';

export const FACTION_RELATIONS: FactionRelations = {
  raiders: { raiders: 100, independents: -100, traders: -100, scavengers: -60, beasts: -80 },
  independents: { raiders: -100, independents: 100, traders: 0, scavengers: 0, beasts: -80 },
  traders: { raiders: -100, independents: 0, traders: 100, scavengers: 0, beasts: -80 },
  scavengers: { raiders: -70, independents: 0, traders: 0, scavengers: 100, beasts: -80 },
  beasts: { raiders: -80, independents: -80, traders: -80, scavengers: -80, beasts: 100 },
};
