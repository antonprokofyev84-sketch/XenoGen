/**
 * Какие настройки фракции задаются в data/initial/factions.ts и как представлены
 * отношения в игре. Для встречи двух NPC используется FactionRelations. Для встречи
 * с игроком текущую репутацию и статус возвращает state/gameSlices/factions.ts.
 */
import type { TargetPriorityWeights } from '@/types/groupReaction.types';
import type { FactionId, ReactionProfileId } from '@/types/ids.types';

export interface FactionDefinition {
  /**
   * Относительные веса преимущества, богатства цели и вражды. Архетип меняет их
   * перед сравнением нескольких потенциальных целей.
   */
  targetMotivation: TargetPriorityWeights;
  /** Начальная репутация игрока у фракции. При создании мира копируется в reputationById. */
  initialReputation: number;
  /**
   * Шанс добровольно помочь своим при равных силах в процентах. К силе защиты
   * уже прибавлен сам доброволец. При перевесе шанс меняется по GROUP_ASSISTANCE
   * из region.rules.ts. Ноль полностью отключает добровольную помощь.
   */
  assistance: number;
  /** Ключ в REACTION_PROFILES. Нужен каждой фракции с мобильными отрядами на карте. */
  reactionProfileId?: ReactionProfileId;
}

export type FactionDefinitionMap = Readonly<Record<FactionId, FactionDefinition>>;

/** Отношение фракции наблюдателя к фракции цели; строки мобильных фракций полны. */
export type FactionRelations = Readonly<Record<FactionId, Readonly<Record<FactionId, number>>>>;

export type FactionStatus = 'enemy' | 'neutral' | 'ally' | 'player';

export interface FactionRelation {
  reputation: number;
  status: FactionStatus;
}
