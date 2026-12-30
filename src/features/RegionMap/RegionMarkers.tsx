/**
 * Отображает метки игрока, выходов, POI и боёв. Доступную разведке информацию
 * готовит groupPresentation.ts, рисунки значков находятся в MarkerArt.tsx.
 * Клик передаёт время события контроллеру, чтобы он учёл движение до самого клика.
 */
import type { CSSProperties, Ref } from 'react';

import ExitArt from '@/assets/region/icons/region-exit.svg?react';
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { t } from '@/systems/text/i18n';
import { resolveRegionPoiName } from '@/systems/world/locationPresentation';
import type { FactionStatus } from '@/types/factions.types';
import type { RegionPoint } from '@/types/region.types';

import { BattleArt, GroupArt, MotionArrows, PlaceArt } from './MarkerArt';
import type { RegionHudState } from './RegionController';
import { worldToScreen } from './mapTransform';
import type { MapTransform } from './mapTransform';

interface MarkerLabelProps {
  name: string;
  relation?: FactionStatus;
  activity?: string;
}

function MarkerLabel({ name, relation, activity }: MarkerLabelProps) {
  return (
    <span className="regionLabel" aria-hidden="true">
      <span>
        {name}
        {relation && <b> [{t(`regionMap.relation.${relation}`)}]</b>}
      </span>
      {activity && <small>{activity}</small>}
    </span>
  );
}

interface MapButtonProps {
  disabled: boolean;
  onSelect: (timestamp: number) => void;
}

function markerPosition(point: RegionPoint, transform: MapTransform): CSSProperties {
  const { x, y } = worldToScreen(point, transform);
  return { '--x': x + 'px', '--y': y + 'px' } as CSSProperties;
}

interface ExitMarkerProps extends MapButtonProps {
  exit: RegionPoint;
  transform: MapTransform;
}

export function ExitMarker({ exit, transform, disabled, onSelect }: ExitMarkerProps) {
  const name = t('regionMap.exit');
  return (
    <div className="regionMarker" data-kind="exit" style={markerPosition(exit, transform)}>
      <button
        type="button"
        className="regionExitButton"
        aria-label={name}
        disabled={disabled}
        onClick={(event) => onSelect(event.timeStamp)}
      >
        <ExitArt className="regionArt" aria-hidden="true" />
      </button>
      <MarkerLabel name={name} />
    </div>
  );
}

interface PoiMarkerProps extends MapButtonProps {
  ref: Ref<HTMLDivElement>;
  marker: RegionHudState['medallions'][number];
  selected: boolean;
}

/**
 * Одна кнопка для отряда или места. До опознания цели скрываем её категорию
 * и используем сведения, доступные в текущем состоянии разведки.
 */
export function PoiMarker({ ref, marker, disabled, selected, onSelect }: PoiMarkerProps) {
  const { templateId } = marker;
  const template = POI_TEMPLATES[templateId];
  const category =
    marker.discoveryState === 'revealed' && !template.movement
      ? (template.category ?? 'general')
      : undefined;
  const hint = category ? t(`regionMap.placeCategory.${category}`) : marker.hint;
  const name = resolveRegionPoiName(templateId, marker.discoveryState);
  const { relation, pace } = marker;
  const label = [name, relation && t(`regionMap.relation.${relation}`), hint]
    .filter(Boolean)
    .join(' · ');
  return (
    <div
      className="regionMarker"
      ref={ref}
      data-kind={template.movement ? 'group' : 'place'}
      data-size={template.medallionSize}
      data-relation={relation}
      data-discovery={marker.discoveryState}
    >
      <button
        type="button"
        className="regionPoiButton"
        aria-label={label}
        data-poi-id={marker.id}
        aria-pressed={selected}
        disabled={disabled}
        onClick={(event) => onSelect(event.timeStamp)}
      >
        {template.movement ? (
          <GroupArt faction={marker.faction} maneuver={marker.maneuver} />
        ) : (
          <PlaceArt category={category} />
        )}
      </button>
      {pace && <MotionArrows pace={pace} />}
      <MarkerLabel name={name} relation={relation} activity={hint} />
    </div>
  );
}

export function PlayerMarker({ ref, live }: { ref: Ref<HTMLSpanElement>; live: RegionHudState }) {
  let activity = t('regionMap.groupStanding');
  if (live.camp) activity = t('regionMap.camp');
  else if (live.target) activity = t(`regionMap.travelModes.${live.travelMode}`);
  const name = t('regionMap.party');
  return (
    <span
      className="regionMarker"
      data-kind="player"
      ref={ref}
      role="img"
      aria-label={t('regionMap.groupTooltip', { name, state: activity })}
    >
      <span className="regionHoverArea" />
      {live.target && (
        <>
          <span className="regionTrail" aria-hidden="true" />
          <MotionArrows pace={live.travelMode} />
        </>
      )}
      <GroupArt faction="player" />
      <MarkerLabel name={name} activity={activity} />
    </span>
  );
}

export function BattleMarker({
  battle,
  transform,
}: {
  battle: RegionHudState['battles'][number];
  transform: MapTransform;
}) {
  return (
    <span
      className="regionMarker"
      role="img"
      aria-label={battle.label}
      data-kind="battle"
      data-discovery={battle.discoveryState}
      style={markerPosition(battle, transform)}
    >
      <span className="regionHoverArea" />
      <BattleArt />
      <MarkerLabel name={battle.name} activity={battle.details} />
    </span>
  );
}
