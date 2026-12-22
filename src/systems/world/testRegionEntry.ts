import { produce } from 'immer';
import { onTestFinished } from 'vitest';

import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { worldDraft } from '@/state/gameSlices/world';
import { useGameState } from '@/state/useGameState';
import type { PoiPopulationDefinition } from '@/types/poiContent.types';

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
