/**
 * Какие настройки фракции задаются в data/initial/factions.ts и как представлены
 * отношения в игре. Для встречи двух NPC используется FactionRelations. Для встречи
 * с игроком текущую репутацию и статус возвращает state/gameSlices/factions.ts.
 */
import type { ReactionWindows, TargetPriorityWeights } from '@/types/groupReaction.types';
import type { FactionId } from '@/types/ids.types';

export interface FactionDefinition {
  /** Наёмная охрана использует отношения нанимателя, сохраняя собственную тактику. */
  isMercenary?: boolean;
  /**
   * Относительные веса преимущества, богатства цели и вражды. Архетип меняет их
   * перед сравнением нескольких потенциальных целей.
   */
  targetMotivation: TargetPriorityWeights;
  /** Начальная репутация игрока у фракции. При создании мира копируется в reputationById. */
  initialReputation: number;
  /**
   * Правила определяют, как прогноз победы влияет на шансы атаки, обхода цели и помощи в бою.
   * Поле обязательно для фракций с отрядами на карте региона.
   * Если для действия нет правила, его шанс равен 0%.
   */
  groupReactionRules?: ReactionWindows;
}

export type FactionDefinitionMap = Readonly<Record<FactionId, FactionDefinition>>;

/** Для каждой пары фракций отрядов задаётся отношение наблюдателя к цели. */
export type FactionRelations = Readonly<Record<FactionId, Readonly<Record<FactionId, number>>>>;

export type FactionStatus = 'enemy' | 'neutral' | 'ally' | 'player';

export interface FactionRelation {
  reputation: number;
  status: FactionStatus;
}
