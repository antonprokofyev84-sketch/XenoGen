/**
 * Общая панель времени, параметров локации и системное меню. В POI и обзоре
 * LocationHud читает данные из мира. На карте региона RegionHud передаёт в GameHud
 * локальные часы контроллера, которые могут опережать время в основном сторе.
 */
import type { MouseEventHandler, ReactNode } from 'react';

import { START_DATE } from '@/constants';
import { useGameState } from '@/state/useGameState';
import { t } from '@/systems/text/i18n';
import { resolveLocationPresentation } from '@/systems/world/locationPresentation';
import type { LocationPresentation } from '@/systems/world/locationPresentation';
import { REGION_PARAMETER_KEYS } from '@/types/region.types';
import { diffCalendarDays } from '@/utils/diffCalendarDays';
import { resolveTimeOfDay } from '@/utils/timeOfDay';

import { GameIcon } from './GameIcon';
import { GameTooltip } from './GameTooltip';

import './GameHud.scss';

interface LocationHudProps {
  layout?: 'poi';
  location: LocationPresentation;
  time: number;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  children?: ReactNode;
}

interface RegionHudProps {
  layout: 'region';
  title: string;
  sector: string;
  regionLevels: LocationPresentation['regionLevels'];
  time: number;
  children: ReactNode;
}

function GameClock({ time, region = false }: { time: number; region?: boolean }) {
  const clock = new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const day = t('gameHud.day', { day: diffCalendarDays(START_DATE, time) + 1 });
  const slot = resolveTimeOfDay(time);
  const description = t(`gameHud.timeOfDay.${slot}`);
  if (region) {
    const icons = {
      late_night: 'moon',
      early_morning: 'dawn',
      morning: 'dawn',
      afternoon: 'sun',
      evening: 'dawn',
      night: 'moon',
    } as const;
    return (
      <div className="regionClock">
        <GameIcon name={icons[slot]} />
        <strong>{clock}</strong>
        <span>
          {day}
          <small>{description}</small>
        </span>
      </div>
    );
  }
  return (
    <div className="gameTime">
      <span>
        {day}
        <span className="gameTimeOfDay"> · {description}</span>
      </span>
      <span>{clock}</span>
    </div>
  );
}

function RegionStats({ regionLevels }: Pick<LocationPresentation, 'regionLevels'>) {
  return (
    <div className="gameRegionStats" aria-label={t('gameHud.regionParameters')}>
      {REGION_PARAMETER_KEYS.map((key) => {
        const value = regionLevels?.[key];
        const label = `${t(`gameHud.parameters.${key}`)}: ${value ?? t('gameHud.unknown')}`;
        return (
          <GameTooltip key={key} label={label}>
            <span className="gameRegionStat" tabIndex={0} aria-label={label}>
              <GameIcon name={key} />
              <span>{value ?? '—'}</span>
            </span>
          </GameTooltip>
        );
      })}
    </div>
  );
}

/** Локация открытого POI или выбранной на обзорной карте клетки. */
export function LocationHud({ locationId, children }: { locationId: string; children: ReactNode }) {
  const poiSlice = useGameState((state) => state.poiSlice);
  const world = useGameState((state) => state.world);
  const position = useGameState((state) => state.party.currentPartyPosition);
  const collapsed = useGameState((state) => state.ui.isLocationHudCollapsed);
  const toggleLocationHud = useGameState((state) => state.ui.toggleLocationHud);
  const location = resolveLocationPresentation(
    { poiSlice, world, party: { currentPartyPosition: position } },
    locationId,
  );
  return (
    <GameHud
      location={location}
      time={world.currentTime}
      collapsed={collapsed}
      onToggleCollapsed={toggleLocationHud}
    >
      {children}
    </GameHud>
  );
}

export function GameHud(props: LocationHudProps | RegionHudProps) {
  if (props.layout === 'region') {
    return (
      <>
        <header className="regionHeading" aria-label={t('gameHud.locationInformation')}>
          <h2>
            <GameIcon name="region" />
            <strong>{props.title}</strong>
            <span>
              {t('regionMap.sector')} <b>{props.sector}</b>
            </span>
          </h2>
          <RegionStats regionLevels={props.regionLevels} />
        </header>
        <footer className="regionDock">
          <GameClock time={props.time} region />
          {props.children}
        </footer>
      </>
    );
  }
  const { location, time, collapsed, onToggleCollapsed, children } = props;
  return (
    <div className="gameHudStack">
      <aside
        className={`gameLocation poiMetalPanel${collapsed ? ' isCollapsed' : ''}`}
        aria-label={t('gameHud.locationInformation')}
      >
        <header>
          <h2>{location.title}</h2>
          <button
            type="button"
            className="game-button gameLocationToggle"
            aria-label={t(collapsed ? 'gameHud.expand' : 'gameHud.collapse')}
            aria-expanded={!collapsed}
            aria-controls="game-location-details"
            onClick={onToggleCollapsed}
          >
            <GameIcon name={collapsed ? 'chevronDown' : 'chevronUp'} />
          </button>
        </header>
        <div id="game-location-details" hidden={collapsed}>
          {location.parentTitle && <p className="gameLocationParent">{location.parentTitle}</p>}
          <p className="gameLocationStatus">{location.status}</p>
          <RegionStats regionLevels={location.regionLevels} />
        </div>
        <div className="gameLocationSummary">
          <GameClock time={time} />
          <GameTooltip label={t('gameHud.expeditionUnavailable')}>
            <div className="gameExpedition">
              <span>
                <GameIcon name="cube" />
                <span className="gameExpeditionLabel">{t('gameHud.expeditionPoints')}</span>
              </span>
              <span>—</span>
            </div>
          </GameTooltip>
        </div>
      </aside>
      {children}
    </div>
  );
}

const menuItems = {
  bag: { label: 'gameHud.inventory', key: 'I' },
  journal: { label: 'gameHud.journal', key: 'J' },
  party: { label: 'gameHud.party', key: 'P' },
  map: { label: 'gameHud.map', key: 'M' },
  settings: { label: 'gameHud.settings', key: 'Esc' },
} as const;

/**
 * Принимает обработчики переходов от экрана карты, чтобы перед уходом записать
 * движение и бои в мир. Остальные экраны могут использовать обычные команды UI.
 */
export function GameSystemMenu({
  onOpenInventory,
  onOpenMap,
}: {
  onOpenInventory?: MouseEventHandler<HTMLButtonElement>;
  onOpenMap?: MouseEventHandler<HTMLButtonElement>;
} = {}) {
  const openInventory = useGameState((state) => state.ui.openCharacterDetails);
  const goToScreen = useGameState((state) => state.ui.goToScreen);
  const screen = useGameState((state) => state.ui.currentScreen);
  const region = screen === 'regionMap';
  const actions: Partial<Record<keyof typeof menuItems, MouseEventHandler<HTMLButtonElement>>> = {
    bag: onOpenInventory ?? openInventory,
    map: onOpenMap ?? (() => goToScreen('strategicMap')),
  };
  const icons = region
    ? (['bag', 'journal', 'party', 'map', 'settings'] as const)
    : (['bag', 'map', 'party', 'settings'] as const);
  return (
    <nav
      className={region ? 'regionMenu' : 'gameSystemMenu poiMetalPanel'}
      aria-label={t('gameHud.systemMenu')}
    >
      {icons.map((icon) => {
        const item = menuItems[icon];
        const label = t(item.label);
        const action = actions[icon];
        return (
          <GameTooltip
            key={icon}
            placement={region ? 'top' : 'bottom'}
            label={action ? label : t('gameHud.comingLater', { label })}
          >
            <button
              type="button"
              className="game-button"
              aria-label={label}
              aria-keyshortcuts={region && action ? item.key : undefined}
              disabled={!action || (icon === 'map' && screen === 'strategicMap')}
              onClick={action}
            >
              <GameIcon name={icon} />
              {region && <small aria-hidden="true">{item.key}</small>}
            </button>
          </GameTooltip>
        );
      })}
    </nav>
  );
}
