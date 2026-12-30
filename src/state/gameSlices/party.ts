/**
 * Состав партии, лидер, пленники и положение партии в дереве мира. Когда игрок
 * идёт по региону, currentPartyPosition содержит ID клетки. При входе в таверну —
 * ID таверны. Точные координаты на открытой карте ведёт RegionController.
 */
import { INITIAL_PARTY_POSITION } from '@/data/initial/party';
import type { StoreState } from '@/state/useGameState';
import { isValidPlayerRegionTestInput } from '@/systems/region/playerProfile';
import type { MainStatKey } from '@/types/character.types';
import type { PlayerRegionTestInput, PlayerRegionTestSettings } from '@/types/groupArchetype.types';
import type { Captive } from '@/types/party.types';
import type { RegionPartyActivity, RegionPoint, RegionTravelMode } from '@/types/region.types';

import type { GameSlice } from '../types';
import { characterDraft, characterSelectors } from './characters';

const BASE_CAPTIVES_NUMBER = 2;
const BASE_PARTY_SIZE = 2;
const CHARISMA_PER_PARTY_SLOT = 40;
const STRENGTH_PER_CAPTIVE_SLOT = 80;
const NON_LEADER_STAT_PENALTY = 20;

export interface PartySlice {
  regionTestSettings: PlayerRegionTestSettings;
  leaderId: string;
  activeIds: string[];
  reserveIds: string[];
  captives: Captive[];
  currentPartyPosition: string;
  /** Координаты на карте или точка возврата, пока партия внутри POI. */
  regionPosition: RegionPoint;
  regionActivity: RegionPartyActivity;
  travelMode: RegionTravelMode;
  morale: number;

  actions: {
    setRegionTestSettings: (input: PlayerRegionTestInput) => boolean;
    addMember: (characterId: string) => void;
    removeMember: (characterId: string) => void;
    changeStamina: (delta: number) => void;
    addCaptive: (captive: Captive) => void;
    removeCaptive: (captiveId: string) => void;
  };
}

/** До создания персонажа ID героя уже есть в составе, а самого героя ещё нет. */
function resolveMembers(state: StoreState, ids: readonly string[]) {
  return ids
    .map((id) => characterSelectors.selectCharacterById(id)(state))
    .filter((member) => member !== undefined);
}

export const partySelectors = {
  selectAllMemberIds: (state: StoreState) => [...state.party.activeIds, ...state.party.reserveIds],
  selectAllPartyMembers: (state: StoreState) =>
    resolveMembers(state, partySelectors.selectAllMemberIds(state)),
  selectActivePartyMembers: (state: StoreState) => resolveMembers(state, state.party.activeIds),
  selectReserveMembers: (state: StoreState) => resolveMembers(state, state.party.reserveIds),

  /** Возвращает максимальный размер отряда, зависящий от Харизмы протагониста */
  selectMaxPartySize: (state: StoreState): number => {
    const partyLeader = state.characters.byId[state.party.leaderId];

    return BASE_PARTY_SIZE + Math.floor(partyLeader.skills.charisma / CHARISMA_PER_PARTY_SLOT);
  },

  /** Возвращает максимальное количество пленников, зависящее от Силы отряда */
  selectMaxCaptives: (state: StoreState): number => {
    const partyMembers = partySelectors.selectAllPartyMembers(state);
    const totalStrength = partyMembers.reduce((sum, char) => sum + char.mainStats.str, 0);
    return BASE_CAPTIVES_NUMBER + Math.floor(totalStrength / STRENGTH_PER_CAPTIVE_SLOT);
  },
  /** При проверке характеристики учитываем штраф для всех бойцов, кроме лидера. */
  selectHighestEffectiveMainStat:
    (stat: MainStatKey) =>
    (state: StoreState): number => {
      const { leaderId } = state.party;
      let highestValue = characterSelectors.selectEffectiveMainStats(leaderId)(state)[stat];
      for (const id of partySelectors.selectAllMemberIds(state)) {
        if (id === leaderId) continue;
        const value = characterSelectors.selectEffectiveMainStats(id)(state)[stat];
        highestValue = Math.max(highestValue, value - NON_LEADER_STAT_PENALTY);
      }
      return highestValue;
    },
  selectIsPartyFatigued: (state: StoreState): boolean => {
    const partyMembers = partySelectors.selectAllPartyMembers(state);
    return partyMembers.some((member) => member.stamina < 0);
  },
};

/** При общем расходе сил учитываем и активных бойцов, и резерв. */
const changeStaminaDraft = (state: StoreState, delta: number) => {
  const allMemberIds = partySelectors.selectAllMemberIds(state);

  for (const memberId of allMemberIds) {
    characterDraft.changeStamina(state, memberId, delta);
  }
};

/** Эти операции вызываются из уже начатой транзакции мира или действия игрока. */
export const partyDraft = {
  changeStamina: changeStaminaDraft,
};

/** И первый запуск, и новая игра начинают путь без старого маршрута или лагеря. */
export function initialPartyTravel() {
  return {
    currentPartyPosition: INITIAL_PARTY_POSITION.cellId,
    regionPosition: { ...INITIAL_PARTY_POSITION.position },
    regionActivity: null,
    travelMode: 'normal' as const,
  };
}

export const createPartySlice: GameSlice<PartySlice> = (set) => ({
  regionTestSettings: { playerPower: 1 },
  activeIds: ['protagonist'], // Начинаем только с протагониста
  leaderId: 'protagonist',
  reserveIds: [],
  captives: [],
  ...initialPartyTravel(),
  morale: 75,
  actions: {
    setRegionTestSettings: (input) => {
      if (!isValidPlayerRegionTestInput(input)) return false;
      const { playerPower, playerProsperity } = input;
      set((state) => {
        const settings = state.party.regionTestSettings;
        if (playerPower !== undefined) settings.playerPower = playerPower;
        // null возвращает расчёт по региону, пропущенное поле сохраняет прежнюю настройку.
        if (playerProsperity === null) delete settings.playerProsperity;
        else if (playerProsperity !== undefined) settings.playerProsperity = playerProsperity;
      });
      return true;
    },
    addMember: (characterId) =>
      set((state) => {
        if (!Object.hasOwn(state.characters.byId, characterId)) return;
        const maxPartySize = partySelectors.selectMaxPartySize(state);
        const isAlreadyInParty = partySelectors.selectAllMemberIds(state).includes(characterId);
        if (state.party.activeIds.length < maxPartySize && !isAlreadyInParty) {
          state.party.activeIds.push(characterId);
        }
      }),
    removeMember: (characterId) =>
      set((state) => {
        // Сила партии распределяется между активными бойцами. Последний остаётся в строю.
        if (state.party.activeIds.length === 1) return;
        state.party.activeIds = state.party.activeIds.filter((id) => id !== characterId);
      }),
    changeStamina: (delta: number) => {
      if (!Number.isFinite(delta)) return;
      set((state) => {
        changeStaminaDraft(state, delta);
      });
    },
    addCaptive: (captive) =>
      set((state) => {
        const maxCaptives = partySelectors.selectMaxCaptives(state);
        if (state.party.captives.length < maxCaptives) {
          state.party.captives.push(captive);
        }
      }),
    removeCaptive: (captiveId) =>
      set((state) => {
        state.party.captives = state.party.captives.filter((c) => c.id !== captiveId);
      }),
  },
});
