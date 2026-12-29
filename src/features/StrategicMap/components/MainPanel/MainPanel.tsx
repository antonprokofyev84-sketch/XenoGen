/**
 * Строит карточки регионов из REGION_MAP_DEFINITIONS. При нажатии запоминает
 * выбранную клетку в useMapInteractionStore. StrategicMap обновляет по ней обзор.
 */
import { REGION_MAP_DEFINITIONS } from '@/data/initial/regions';
import { useGameState } from '@/state/useGameState';
import { useMapInteractionStore } from '@/state/useMapInteractionStore';
import { t } from '@/systems/text/i18n';
import { resolveWorldNodeTitle } from '@/systems/world/locationPresentation';

import './MainPanel.scss';

export const MainPanel = ({ selectedId }: { selectedId: string }) => {
  const poiSlice = useGameState((state) => state.poiSlice);
  const select = useMapInteractionStore((state) => state.actions.setFocusedPoiId);
  return (
    <main className="mapArea" aria-label={t('regionMap.overview')}>
      {Object.keys(REGION_MAP_DEFINITIONS).map((id) => {
        // Immutable-реестр хранит под перечисленными ключами определения карт из initial-данных.
        const definition = REGION_MAP_DEFINITIONS[id]!;
        return (
          <button
            key={id}
            type="button"
            className="game-button mapRegionCard"
            aria-pressed={selectedId === id}
            onClick={() => select(id)}
          >
            <img src={definition.background} alt="" />
            <span>{resolveWorldNodeTitle({ poiSlice }, id)}</span>
          </button>
        );
      })}
    </main>
  );
};
