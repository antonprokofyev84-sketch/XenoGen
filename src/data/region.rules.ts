/** Сжатие вертикали: логическая область 1600×1600 отображается как 1600×900. */
export const REGION_MAP_VERTICAL_SCALE = 9 / 16;

/** Пространство ID мест, создаваемых в регионе между синхронизациями. */
export const REGION_POI_ID_PREFIX = 'dynamic:';

/** Общий поиск игрока и NPC на отметках мировых часов. */
export const SCOUT_INTERVAL_GAME_MINUTES = 5;
export const PLAYER_SCOUT_UNKNOWN_THRESHOLD = 0.8;
export const REGION_SCOUT_AUTO_PAUSE = {
  firstDetection: true,
  identification: false,
};

export const GROUP_OBSERVE_INTERVAL_GAME_MINUTES = 2;
export const GROUP_AREA_SEARCH_RADIUS = 120;
export const GROUP_AREA_SEARCH_MINUTES = 8;
export const PRIORITY_SWITCH_MARGIN = 0.2;
/** Радиус обхода и граница, на которой группа замечает сближение с игроком. */
export const GROUP_SAFE_DISTANCE = 100;
export const GROUP_THREAT_GRACE_MINUTES = 3;
export const GROUP_WITHDRAW_MINUTES = 2;
/** Полоса отталкивания от края и максимальный вклад одной внутренней нормали. */
export const GROUP_FLEE_BOUNDARY_RADIUS = 160;
export const GROUP_FLEE_BOUNDARY_WEIGHT = 1.25;
export const REGION_EXACT_CATCH_UP_MINUTES = 24 * 60;
export const ESCORT_RULES = {
  supportRadius: 80,
  alertRadius: 200,
  maxPursuitDistance: 300,
} as const;
/** Расстояние от центра POI до точки остановки отряда. */
export const ROUTE_STOP_RADIUS = 68;
export const CARAVAN_ROUTE_RULES = {
  secondStopChance: 0.5,
  minStayHours: 3,
  maxStayHours: 6,
} as const;
export const GROUP_ALERT_MINUTES = 60;
export const GROUP_BRIBE_MEMORY_MINUTES = 24 * 60;
export const GROUP_NO_ATTACK_MINUTES = 15;

export const REGION_BATTLE_RULES = {
  tickMinutes: 5,
  discoveryDifficulty: 30,
  mapEffect: { type: 'smoke', visibility: 'always' },
  battlefieldTemplateId: 'battlefield',
  battlefieldChancePerCasualty: 0.15,
  advantageChancePerSide: 0.25,
  dieSides: 12,
  /** Попадание при результате броска от 1 до указанного значения включительно. */
  hitThreshold: { advantage: 3, even: 2, disadvantage: 1 },
} as const;

/** Временная сложность обнаружения отряда до расчёта его скрытности. */
export const PLAYER_DETECTION_DIFFICULTY = 25;

export const GAME_MINUTES_PER_REAL_SECOND = 2.5;
export const REGION_STEP_GAME_MINUTES = 0.1;
export const REGION_TIME_SPEEDS = [1, 2, 4] as const;
export const REGION_CAMP_REST_MINUTES = [60, 180] as const;
/** Во время выбранного отдыха за реальную секунду проходит один игровой час. */
export const REGION_CAMP_TIME_SPEED = 60 / GAME_MINUTES_PER_REAL_SECOND;
export const MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE = 0.384;
export const PLAYER_BASE_SPEED = 42;
export const MIN_GROUP_WALK_SPEED = 5;
export const PLAYER_HEADCOUNT_SPEED_PENALTY = 0.5;
export const NPC_HEADCOUNT_SPEED_PENALTY = 0.5;
export const PLAYER_REGION_SPEED = PLAYER_BASE_SPEED * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE;
export const PLAYER_TRAVEL_MODES = {
  normal: { speed: 1, detection: 1 },
  stealth: { speed: 0.65, detection: 1.5 },
} as const;
export const NPC_PACE_SPEED = { normal: 1, slow: 0.65, run: 1.5, rest: 0 } as const;
/** Самый короткий путь движущегося отряда за обычный шаг симуляции. */
export const MIN_GROUP_STEP_DISTANCE =
  MIN_GROUP_WALK_SPEED *
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE *
  NPC_PACE_SPEED.slow *
  REGION_STEP_GAME_MINUTES;
export const NPC_RUN_STAMINA_PER_MINUTE = 1;
export const NPC_SLOW_RECOVERY_PER_MINUTE = 0.5;
export const NPC_REST_RECOVERY_PER_MINUTE = 1;
export const NPC_PURSUIT_STAMINA_FLOOR = 0.2;
/** Между центрами отрядов или отряда и POI в несжатых координатах карты. */
export const REGION_POI_CONTACT_DISTANCE = 26;
export const REGION_GROUND_CANCEL_DISTANCE = 16;

/** Отдельная стоимость подтверждённого входа с карты; возврат на карту бесплатный. */
export const REGION_POI_ENTRY_COST = {
  timeCost: 0,
  staminaCost: 0,
};
