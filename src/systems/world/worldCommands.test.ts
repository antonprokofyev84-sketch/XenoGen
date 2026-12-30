import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { partySelectors } from '@/state/gameSlices/party';
import { useGameState } from '@/state/useGameState';
import { restingStaminaRecovery } from '@/systems/characters/stamina';
import { resolvePlayerRegionProfile } from '@/systems/region/playerProfile';
import { configureGameRng } from '@/systems/rolls/rng';
import { startRegionGame } from '@/systems/world/testRegionEntry';

const state = useGameState.getState;
const stamina = () => state().characters.byId.protagonist.stamina;

beforeEach(() => startRegionGame(812));
afterEach(() => configureGameRng({ mode: 'random' }));

describe('World time and party commands', () => {
  it.each([NaN, Infinity, -Infinity, Number.MAX_VALUE, -5, 0, 0.000001])(
    'rejects %s minutes before changing the clock or stamina',
    (minutes) => {
      state().party.actions.changeStamina(-10);
      const before = state();
      before.world.actions.changeTime(minutes);
      expect(state()).toBe(before);
      before.world.actions.restForMinutes(minutes);
      expect(state()).toBe(before);
    },
  );

  it('recovers stamina for exactly the milliseconds added to the clock', () => {
    state().party.actions.changeStamina(-10);
    const time = state().world.currentTime;
    const initial = stamina();
    state().world.actions.restForMinutes(0.500001);
    expect(state().world.currentTime - time).toBe(30000);
    expect(stamina()).toBe(initial + restingStaminaRecovery(0.5));
  });

  it.each([NaN, Infinity, -Infinity])('rejects invalid party stamina change %s', (delta) => {
    const before = state();
    before.party.actions.changeStamina(delta);
    expect(state()).toBe(before);
  });

  it('only includes the protagonist in the roster after character creation', () => {
    expect(partySelectors.selectAllPartyMembers(useGameState.getInitialState())).toEqual([]);
    expect(partySelectors.selectAllPartyMembers(state())).toEqual([
      state().characters.byId.protagonist,
    ]);
  });

  it('keeps at least one real fighter in the active party', () => {
    state().party.actions.addMember('missing');
    state().party.actions.removeMember('protagonist');
    expect(state().party.activeIds).toEqual(['protagonist']);
    expect(resolvePlayerRegionProfile(state())).toMatchObject({ headcount: 1, fighterPower: 1 });
  });

  it('lets an existing companion join and leave the party', () => {
    useGameState.setState((draft) => {
      draft.characters.byId.companion = { ...draft.characters.byId.protagonist, id: 'companion' };
    });
    state().party.actions.addMember('companion');
    expect(state().party.activeIds).toEqual(['protagonist', 'companion']);
    state().party.actions.removeMember('companion');
    expect(state().party.activeIds).toEqual(['protagonist']);
  });
});
