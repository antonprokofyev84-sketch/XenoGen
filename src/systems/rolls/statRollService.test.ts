import { afterEach, expect, it } from 'vitest';

import { characterSelectors } from '@/state/gameSlices/characters';
import { useGameState } from '@/state/useGameState';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { rollStatCheck } from '@/systems/rolls/statRollService';
import { startRegionGame } from '@/systems/world/testRegionEntry';

afterEach(() => configureGameRng({ mode: 'random' }));

it('uses one d100 per skill or stat check and counts equality as success', () => {
  startRegionGame();
  const state = useGameState.getState();
  const characterId = 'protagonist';
  const { trade } = characterSelectors.selectEffectiveSkills(characterId)(state);
  const { str } = characterSelectors.selectEffectiveMainStats(characterId)(state);
  configureGameRng({ mode: 'seeded', seed: 1 });
  const reference = createSeededRng(1);
  const roll = 1 + Math.floor(reference() * 100);
  const difficulty = trade + 100 - roll;
  expect(rollStatCheck(state, { characterId, stat: 'trade', difficulty })).toEqual({
    stat: 'trade',
    statValue: trade,
    difficulty,
    totalChance: roll,
    roll,
    success: true,
    difference: 0,
  });
  expect(rollStatCheck(state, { characterId, stat: 'str' })).toMatchObject({
    statValue: str,
    difficulty: 0,
    totalChance: 100 + str,
    roll: 1 + Math.floor(reference() * 100),
  });
  const thirdRoll = 1 + Math.floor(reference() * 100);
  expect(
    rollStatCheck(state, { characterId, stat: 'str', difficulty: str + 101 - thirdRoll }),
  ).toMatchObject({
    success: false,
    difference: 1,
  });
  expect(gameRng()).toBe(reference());
});
