import { produce } from 'immer';
import { onTestFinished } from 'vitest';

import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { poiDraft } from '@/state/gameSlices/poi';
import { worldDraft } from '@/state/gameSlices/world';
import { useGameState } from '@/state/useGameState';
import { applyRegionChange } from '@/systems/effects/regionEffects';
import { finishInteractionStep } from '@/systems/interaction/interactionState';
import { configureGameRng } from '@/systems/rolls/rng';
import type { PoiPopulationDefinition } from '@/types/poiContent.types';
import type { RegionParameterKey } from '@/types/region.types';
import type { CellNode } from '@/types/worldNode.types';

/** Новая игра с воспроизводимыми стартовыми параметрами до первой сборки карты. */
export function startRegionGame(seed = 812) {
  configureGameRng({ mode: 'seeded', seed });
  useGameState.setState(useGameState.getInitialState(), true);
  const { actions, protagonistId } = useGameState.getState().characters;
  actions.resetProtagonist();
  actions.finalizeCharacterCreation(protagonistId);
  useGameState.getState().world.actions.startNewGame();
}

export function markFixturePoiForRemoval(poiId: string) {
  useGameState.setState((draft) => {
    poiDraft.markPoiForRemoval(draft, poiId);
    finishInteractionStep(draft);
  });
}

export function changeFixtureRegionParameter(
  cellId: string,
  cellParam: RegionParameterKey,
  delta: number,
) {
  useGameState.setState((draft) => {
    const cell = draft.poiSlice.pois[cellId] as CellNode;
    applyRegionChange({ cell, cellParam, delta });
  });
}

/** Задаёт параметры шаблона на время теста. Численность созданных POI остаётся прежней. */
export function setFixturePopulationTemplate(
  id: string,
  population: PoiPopulationDefinition & { headcount: number },
) {
  const template = POI_TEMPLATES[id];
  onTestFinished(() => {
    POI_TEMPLATES[id] = template;
  });
  POI_TEMPLATES[id] = { ...template, population };
}

/** Начало сценария на уже открытой карте без пропущенного игрового времени. */
export function setFixtureRegionTime(time: number) {
  useGameState.setState(
    produce(useGameState.getState(), (draft) => {
      draft.world.currentTime = time;
      // Тесты вызывают helper после запуска новой игры в стартовой клетке.
      draft.world.regions['0-0']!.lastSimulatedTime = time;
    }),
  );
}

/** Подготовка тестовой сцены без движения по карте и расходов времени. */
export function enterFixtureHub() {
  useGameState.setState(
    produce(useGameState.getState(), (draft) => {
      worldDraft.relocateToPoi(draft, 'fixtureHub');
    }),
  );
}
