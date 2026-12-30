/**
 * Показывает состояние партии и кнопки управления временем на открытой карте.
 * Часы и выносливость читаем из контроллера, потому что они меняются между
 * синхронизациями. Здоровье, портреты и ресурсы берём из основного стора.
 */
import { useState } from 'react';

import protagonist from '@/assets/region/protagonist.svg';
import { GameHud, GameSystemMenu } from '@/components/GameHud/GameHud';
import { GameIcon } from '@/components/GameHud/GameIcon';
import { GameTooltip } from '@/components/GameHud/GameTooltip';
import { PROTAGONIST_ID } from '@/constants';
import { REGION_CAMP_TIME_SPEED, REGION_TIME_SPEEDS } from '@/data/region.rules';
import textData from '@/locales/en';
import { characterSelectors } from '@/state/gameSlices/characters';
import { inventorySelectors } from '@/state/gameSlices/inventory';
import { useGameState } from '@/state/useGameState';
import { resolveNpcPortrait } from '@/systems/npc/npcImageResolver';
import { isResting } from '@/systems/region/playerCommands';
import { t } from '@/systems/text/i18n';
import { resolveCellRegionLevels } from '@/systems/world/regionLevels';
import type { CellNode } from '@/types/worldNode.types';

import type { RegionController, RegionHudState } from './RegionController';

interface RegionHudProps {
  controller: RegionController;
  live: RegionHudState;
}

function RegionResources() {
  const { selectPlayerMoney, selectPlayerItemCount } = inventorySelectors;
  const resources = [
    ['money', t('items.money.name'), useGameState(selectPlayerMoney)],
    ['food', t('regionMap.food'), useGameState(selectPlayerItemCount('food'))],
    ['scrap', t('items.scrap.name'), useGameState(selectPlayerItemCount('scrap'))],
  ] as const;
  return (
    <section className="regionResources" aria-label={t('regionMap.resources')}>
      {resources.map(([icon, label, amount]) => (
        <GameTooltip key={icon} label={label}>
          <span tabIndex={0} aria-label={`${label} ${amount}`}>
            <GameIcon name={icon} />
            {amount.toLocaleString('en-US')}
          </span>
        </GameTooltip>
      ))}
    </section>
  );
}

function MemberPortrait({
  member,
  expanded,
  onToggle,
}: {
  member: RegionHudState['stamina'][number];
  expanded: boolean;
  onToggle: () => void;
}) {
  const { id, name, value, max, tired } = member;
  const hp = useGameState((state) => state.characters.byId[id].hp);
  const maxHp = useGameState((state) => characterSelectors.selectSecondaryStats(id)(state).maxHp);
  const portrait = id === PROTAGONIST_ID ? protagonist : resolveNpcPortrait(id);
  const hurt = hp <= maxHp * 0.25;
  const label = t('regionMap.memberStats', { name, hp, maxHp, stamina: value, maxStamina: max });
  return (
    <button
      className="regionMember"
      type="button"
      aria-label={label}
      aria-expanded={expanded}
      data-hurt={hurt}
      data-tired={tired}
      onClick={onToggle}
    >
      <span className="regionPortrait">
        {portrait ? <img src={portrait} alt="" draggable={false} /> : <GameIcon name="person" />}
        {(hurt || tired) && (
          <span className="regionWarning">
            <GameIcon name={tired ? 'stamina' : 'health'} />
          </span>
        )}
      </span>
      <span className="regionMeter">
        <i style={{ width: `${Math.max(0, (100 * hp) / maxHp)}%` }} />
      </span>
      <span className="regionMeter regionEnergy">
        <i style={{ width: `${Math.max(0, (100 * value) / max)}%` }} />
      </span>
      <span className="regionMemberInfo" aria-hidden="true">
        <strong>{name}</strong>
        <span>
          <GameIcon name="health" />
          {hp}
        </span>
        <span className="regionEnergy">
          <GameIcon name="stamina" />
          {value}
        </span>
      </span>
    </button>
  );
}

function RegionParty({ members }: { members: RegionHudState['stamina'] }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="regionRoster" aria-label={t('gameHud.partyStatus')}>
      {members.map((member) => (
        <MemberPortrait
          key={member.id}
          member={member}
          expanded={expanded}
          onToggle={() => setExpanded(!expanded)}
        />
      ))}
    </section>
  );
}

function TravelControls({ controller, live }: RegionHudProps) {
  const resting = isResting(live.camp);
  const sneaking = live.travelMode === 'stealth';
  return (
    <section className="regionControls" aria-label={t('regionMap.timeControls')}>
      <GameTooltip
        placement="top"
        label={t(live.paused ? 'regionMap.resumeHint' : 'regionMap.pauseHint')}
      >
        <button
          type="button"
          className="game-button"
          aria-label={t(live.paused ? 'regionMap.resume' : 'regionMap.pause')}
          aria-pressed={live.paused}
          onClick={(event) => controller.togglePause(event.timeStamp)}
        >
          <GameIcon name="pause" />
        </button>
      </GameTooltip>
      {resting ? (
        <span className="regionRestSpeed">
          {t('regionMap.speed', { speed: REGION_CAMP_TIME_SPEED })}
        </span>
      ) : (
        REGION_TIME_SPEEDS.map((speed) => (
          <button
            type="button"
            className="game-button"
            key={speed}
            aria-pressed={!live.paused && live.speed === speed}
            onClick={(event) => controller.setSpeed(speed, event.timeStamp)}
          >
            {t('regionMap.speed', { speed })}
          </button>
        ))
      )}
      <GameTooltip placement="top" label={t('regionMap.stealthHint')}>
        <button
          type="button"
          className="game-button"
          aria-label={t('regionMap.stealth')}
          aria-pressed={sneaking}
          disabled={live.camp !== null}
          onClick={(event) =>
            controller.setTravelMode(sneaking ? 'normal' : 'stealth', event.timeStamp)
          }
        >
          <GameIcon name="stealth" />
        </button>
      </GameTooltip>
      <GameTooltip
        placement="top"
        label={t(live.camp ? 'regionMap.packCamp' : 'regionMap.makeCamp')}
      >
        <button
          type="button"
          className="game-button"
          aria-label={t('regionMap.camp')}
          aria-pressed={live.camp !== null}
          disabled={resting}
          onClick={(event) => {
            if (live.camp) controller.packCamp(event.timeStamp);
            else controller.makeCamp(event.timeStamp);
          }}
        >
          <GameIcon name="camp" />
        </button>
      </GameTooltip>
    </section>
  );
}

/**
 * Переходы в инвентарь и обзор идут через controller.navigate. Перед сменой
 * экрана он сохраняет накопленные минуты и позиции отрядов в мире.
 */
export function RegionHud({ controller, live, cell }: RegionHudProps & { cell: CellNode }) {
  return (
    <>
      <RegionResources />
      <GameHud
        layout="region"
        title={textData.mapCellTypes[cell.details.terrain]}
        sector={cell.id}
        regionLevels={resolveCellRegionLevels(cell.details.regionParameters)}
        time={live.currentTime}
      >
        <RegionParty members={live.stamina} />
        <TravelControls controller={controller} live={live} />
        <GameSystemMenu
          onOpenInventory={(event) => controller.navigate('characterDetails', event.timeStamp)}
          onOpenMap={(event) => controller.navigate('strategicMap', event.timeStamp)}
        />
      </GameHud>
    </>
  );
}
