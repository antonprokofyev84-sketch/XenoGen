/**
 * Управляет экраном, который показывает App.tsx, и запоминает, куда вернуться
 * из карточки персонажа или со стратегической карты. Если за время просмотра
 * мир изменился, перед возвратом в регион нужно обновить позиции отрядов и бои.
 */
import { rollVisibleAppearanceChances } from '@/systems/interaction/actionSources';
import { prepareRegionDraft } from '@/systems/world/regionSimulation';

import type { GameSlice } from '../types.ts';
import type { StoreState } from '../useGameState.ts';

export type UIScreen =
  | 'mainMenu'
  | 'characterCreation'
  | 'strategicMap'
  | 'regionMap'
  | 'poiView'
  | 'combat'
  | 'characterDetails';

export interface UISlice {
  currentScreen: UIScreen;
  characterDetailsReturnScreen: UIScreen;
  strategicMapReturnScreen: UIScreen;
  isLocationHudCollapsed: boolean;
  toggleLocationHud: () => void;
  openCharacterDetails: () => void;
  closeCharacterDetails: () => void;
  closeStrategicMap: () => void;
  goToScreen: (screen: UIScreen) => void;
}

/** Запоминает исходный экран. Вызывается также внутри синхронизации открытой карты. */
export function openScreenDraft(ui: UISlice, screen: UIScreen) {
  if (ui.currentScreen === screen) return;
  if (screen === 'characterDetails') ui.characterDetailsReturnScreen = ui.currentScreen;
  if (screen === 'strategicMap') ui.strategicMapReturnScreen = ui.currentScreen;
  ui.currentScreen = screen;
}

export const createUISlice: GameSlice<UISlice> = (set) => ({
  currentScreen: 'mainMenu',
  characterDetailsReturnScreen: 'strategicMap',
  strategicMapReturnScreen: 'regionMap',
  isLocationHudCollapsed: false,
  toggleLocationHud: () =>
    set((state) => {
      state.ui.isLocationHudCollapsed = !state.ui.isLocationHudCollapsed;
    }),
  openCharacterDetails: () =>
    set((state) => {
      openScreenDraft(state.ui, 'characterDetails');
    }),
  closeCharacterDetails: () =>
    set((state) => {
      state.ui.currentScreen = state.ui.characterDetailsReturnScreen;
      if (state.ui.currentScreen === 'regionMap')
        prepareRegionDraft(state, state.party.currentPartyPosition);
      const interaction = state.interactionSlice.currentInteraction;
      if (state.ui.currentScreen === 'poiView' && interaction && !interaction.currentEntry) {
        rollVisibleAppearanceChances(state);
      }
    }),
  closeStrategicMap: () =>
    set((state) => {
      state.ui.currentScreen = state.ui.strategicMapReturnScreen;
      if (state.ui.currentScreen === 'regionMap')
        prepareRegionDraft(state, state.party.currentPartyPosition);
    }),
  goToScreen: (screen) =>
    set((state) => {
      openScreenDraft(state.ui, screen);
      if (screen === 'regionMap') prepareRegionDraft(state, state.party.currentPartyPosition);
    }),
});

export const uiSelector = (state: StoreState) => state.ui;
