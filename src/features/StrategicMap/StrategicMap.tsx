/**
 * Обзор выбранного региона по последним сохранённым данным мира. MainPanel выбирает
 * клетку, а RegionDestinations показывает её известные места и текущие бои.
 * Выбор другой карточки меняет область просмотра, партия остаётся на месте.
 */
import { useShallow } from 'zustand/react/shallow';

import { GameSystemMenu, LocationHud } from '@/components/GameHud/GameHud';
import { GameScene } from '@/components/GameHud/GameScene';
import { GameTooltip } from '@/components/GameHud/GameTooltip';
import { FRAME_DEFINITIONS } from '@/data/initial/frames';
import { REGION_MAP_DEFINITIONS } from '@/data/initial/regions';
import text from '@/locales/en';
import { poiSelectors, useGameState } from '@/state/useGameState';
import { useMapInteractionStore } from '@/state/useMapInteractionStore';
import { regionOverview } from '@/systems/region/groupPresentation';
import { t } from '@/systems/text/i18n';
import { POI_ENTRY_BLOCK_LABELS, resolveRegionPoiName } from '@/systems/world/locationPresentation';
import { resolvePoiEntryBlock } from '@/systems/world/poiEntry';
import type { PoiEntryBlockReason } from '@/systems/world/poiEntry';

import { MainPanel } from './components/MainPanel/MainPanel';

import './StrategicMap.scss';

/**
 * regionOverview объединяет участников боя под одной записью. Подробности и причину
 * закрытого входа можно показывать только у опознанных POI.
 */
function RegionDestinations({ cellId }: { cellId: string }) {
  const discovered = useGameState(useShallow(poiSelectors.selectDiscoveredChildrenOfPoi(cellId)));
  const poiSlice = useGameState((state) => state.poiSlice);
  const world = useGameState((state) => state.world);
  const { battles, destinations } = regionOverview(
    discovered,
    world.regions[cellId]?.activeBattles,
  );
  return (
    <aside className="poiNavigation poiMetalPanel" aria-label={text.mapUi.pointsOfInterest}>
      <h2>{text.mapUi.pointsOfInterest}</h2>
      <div className="poiRoutes">
        {battles.map((battle) => (
          <span
            key={battle.id}
            className="mapPoiSummary"
            tabIndex={0}
            role="img"
            aria-label={battle.label}
          >
            {battle.name}
            {battle.details && <small>{battle.details}</small>}
          </span>
        ))}
        {destinations.map((poi) => {
          const name = resolveRegionPoiName(poi.templateId, poi.details.discoveryState);
          let reason: PoiEntryBlockReason | undefined;
          let intro: string | undefined;
          let status = '';
          if (poi.details.discoveryState === 'revealed') {
            reason = resolvePoiEntryBlock({ poiSlice, world }, poi.id);
            status = reason ? POI_ENTRY_BLOCK_LABELS[reason] : text.worldUi.open;
            intro = FRAME_DEFINITIONS[poi.templateId]?.narrative?.find(
              (block) => typeof block === 'string',
            );
          }
          return (
            <GameTooltip
              key={poi.id}
              label={[name, typeof intro === 'string' ? intro : '', status]
                .filter(Boolean)
                .join('\n')}
            >
              <span className="mapPoiSummary" tabIndex={0}>
                {name}
                {reason && <small>{POI_ENTRY_BLOCK_LABELS[reason]}</small>}
              </span>
            </GameTooltip>
          );
        })}
        {!destinations.length && !battles.length && (
          <p className="mapNoPois">{text.mapUi.emptyPois}</p>
        )}
      </div>
    </aside>
  );
}

export const StrategicMap = () => {
  const rootId = useGameState(
    (state) => state.poiSlice.pois[state.party.currentPartyPosition].rootCellId,
  );
  const focus = useMapInteractionStore((state) => state.focusedPoiId);
  const selectedId = focus && REGION_MAP_DEFINITIONS[focus] ? focus : rootId;
  const closeMap = useGameState((state) => state.ui.closeStrategicMap);
  return (
    <GameScene>
      <MainPanel selectedId={selectedId} />
      <LocationHud locationId={selectedId}>
        <RegionDestinations cellId={selectedId} />
      </LocationHud>
      <section
        className="mapTravelCommands poiMetalPanel"
        aria-label={t('regionMap.overviewCommands')}
      >
        <button type="button" className="game-button" onClick={closeMap}>
          {t('regionMap.closeOverview')}
        </button>
      </section>
      <GameSystemMenu />
    </GameScene>
  );
};
