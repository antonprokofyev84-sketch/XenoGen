/**
 * Экран посещения места или встречи с мобильной группой. Получает из interactionSlice
 * текущую сцену, собеседников и уже рассчитанные варианты действий. Пока игрок читает
 * повествование, навигация недоступна. Открытие истории остаётся локальным состоянием экрана.
 */
import { useState } from 'react';

import { GameSystemMenu, LocationHud } from '@/components/GameHud/GameHud';
import { interactionSelectors, useGameState } from '@/state/useGameState';

import { InteractionHistory } from './components/InteractionHistory';
import { PoiInteractionPanel } from './components/PoiInteractionPanel';
import { NpcFigure, NpcPortraitGrid, PoiNavigation } from './components/PoiSceneParts';
import { SceneViewport } from './components/SceneViewport';
import { TradeModal } from './components/TradeModal/TradeModal';

import './PoiView.scss';

export const PoiView = () => {
  const [historyOpen, setHistoryOpen] = useState(false);
  const interaction = useGameState(interactionSelectors.selectCurrentInteraction);
  const presentation = useGameState(interactionSelectors.selectPresentation);
  const options = useGameState(interactionSelectors.selectInteractionOptions);
  const enterSlot = useGameState((state) => state.interactionSlice.actions.startNpcConversation);
  const isTradeOpen = useGameState((state) => state.interactionSlice.isTrading);
  const isReading = presentation.reading.mode === 'narrative';
  const actions = [
    ...options.actions.frame,
    ...options.actions.poi,
    ...options.actions.slot,
    ...options.actions.personal,
    ...options.actions.quest,
  ];
  if (!interaction) return null;
  const sceneKey = `${interaction.poiId}/${interaction.npcId ?? ''}`;
  return (
    <div className="poiView">
      <SceneViewport>
        <div
          className="poiBackground"
          style={{
            backgroundImage: presentation.background
              ? `url("${presentation.background}")`
              : undefined,
          }}
        />
        <LocationHud locationId={interaction.poiId}>
          <PoiNavigation navigation={options.navigation} disabled={isReading} />
        </LocationHud>
        <PoiInteractionPanel
          key={`${sceneKey}/${interaction.activeFrameId}/${presentation.reading.mode}`}
          interaction={interaction}
          presentation={presentation}
          actions={actions}
          navigation={options.navigation}
          suspended={historyOpen || isTradeOpen}
          onHistory={() => setHistoryOpen(true)}
        />
        {presentation.figure && <NpcFigure figure={presentation.figure} />}
        <NpcPortraitGrid
          key={sceneKey}
          slots={presentation.portraits}
          selectedNpcId={interaction.npcId}
          disabled={isReading || !presentation.isRoot}
          onSelect={enterSlot}
        />
        <GameSystemMenu />
      </SceneViewport>
      {historyOpen && (
        <InteractionHistory log={interaction.log} onClose={() => setHistoryOpen(false)} />
      )}
      {isTradeOpen && <TradeModal />}
    </div>
  );
};
