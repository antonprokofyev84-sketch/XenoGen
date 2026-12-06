export type GameRngSettings = { mode: 'random' } | { mode: 'seeded'; seed: number };

export const gameSettings: { rng: GameRngSettings } = {
  rng: { mode: 'random' },
};
