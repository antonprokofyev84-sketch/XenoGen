export type CharacterGender = 'male' | 'female';

export type MainStatKey = 'str' | 'dex' | 'con' | 'per' | 'int' | 'will' | 'bty';
export type MainStats = Record<MainStatKey, number>;

export const SKILL_KEYS = [
  'melee',
  'range',
  'crafting',
  'science',
  'medicine',
  'charisma',
  'survival',
  'scouting',
  'trade',
] as const;
export type SkillKey = (typeof SKILL_KEYS)[number];
export type Skills = Record<SkillKey, number>;

export type SecondaryStatKey =
  | 'maxHp'
  | 'maxStamina'
  | 'armor'
  | 'evasion'
  | 'meleeAttackPower'
  | 'critChance'
  | 'initiative';

export type SecondaryStats = Record<SecondaryStatKey, number>;

export type BaseStatsKey =
  | 'age'
  | 'gameAge'
  | 'fame'
  | 'baseHp'
  | 'baseStamina'
  | 'baseInitiative'
  | 'baseArmor'
  | 'baseCritChance'
  | 'baseMeleeDamage';
export type BaseStats = Record<BaseStatsKey, number>;

export interface StatBlock {
  mainStats?: Partial<Record<MainStatKey, number>>;
  secondaryStats?: Partial<Record<SecondaryStatKey, number>>;
  skills?: Partial<Record<SkillKey, number>>;
}

export type CharacterStatistic = {
  battlesWon: number;
  battlesLost: number;
  battlesRetreated: number;
  enemiesKilled: number;
  damageDealt: number;
  damageTaken: number;
};

export interface Character {
  id: string;
  templateId: string;
  name: string;
  /** Используется для выбора силуэта, если индивидуальное изображение отсутствует. */
  gender?: CharacterGender;
  hp: number;
  stamina: number;
  baseStats: BaseStats;
  mainStats: MainStats;
  skills: Skills;
  statistics?: CharacterStatistic;
}

export type TemplateStat = number | [base: number, random: number];

export interface ArchetypeTemplate {
  id: string;
  baseStats?: Partial<Record<BaseStatsKey, TemplateStat>>;
  mainStats?: Partial<Record<MainStatKey, TemplateStat>>;
  skills?: Partial<Record<SkillKey, TemplateStat>>;
  traitsRequired?: string[];
  traitsPossible?: string[];
}

export interface CharacterTemplate {
  templateId: string;
  name: string;
  baseStats: Record<BaseStatsKey, TemplateStat>;
  mainStats: Record<MainStatKey, TemplateStat>;
  skills: Record<SkillKey, TemplateStat>;
  traitsRequired?: string[];
  traitsPossible?: string[];
  archetypesPossible?: string[];
}
