/**
 * SVG-рисунки для RegionMarkers.tsx. У мест иконка зависит от категории, у отрядов —
 * от фракции, у боя собственный ромб. Здесь можно изменить вид фишки, не затрагивая
 * разведку и правила выбора цели.
 */
import type { SVGProps } from 'react';

import Lair from '@/assets/region/icons/den.svg?react';
import Dwelling from '@/assets/region/icons/dwelling.svg?react';
import ExplorationSite from '@/assets/region/icons/exploration-site.svg?react';
import Facility from '@/assets/region/icons/facility.svg?react';
import Outpost from '@/assets/region/icons/outpost.svg?react';
import ResourceSite from '@/assets/region/icons/resource-site.svg?react';
import Service from '@/assets/region/icons/service.svg?react';
import Settlement from '@/assets/region/icons/settlement.svg?react';
import PointOfInterest from '@/assets/region/icons/site.svg?react';
import TradingPost from '@/assets/region/icons/trading-post.svg?react';
import type { GroupManeuver } from '@/types/groupReaction.types';
import type { FactionId } from '@/types/ids.types';
import type { PoiCategory } from '@/types/poiContent.types';

const crests = {
  scales:
    'M18 3h4v4l14 3v3h-2l6 13a8 8 0 0 1-16 0l6-14-8-1v22h6l3 4H9l3-4h6V11l-8 1 6 14a8 8 0 0 1-16 0l6-13H4v-3l14-3ZM8 15 4 25h8ZM32 15l-4 10h8Z',
  stag: 'M5 1 6 9l4 4L9 4l4 5v6l4 4-2 3-7-7-6-3L0 6l5 4zm30 0-1 8-4 4 1-9-4 5v6l-4 4 2 3 7-7 6-3 2-6-5 4zM3 19l10 2 4-4h6l4 4 10-2-6 7-4-1-2 6-2 6h-6l-2-6-2-6-4 1zm10 5 5 5-1-4zm14 0-4 1-1 4zm-9 9 2 2 2-2Z',
  fang: 'M3 2 15 9l5-3 5 3 12-7-3 15 4 7-7-2 2 6-7-2-6 12-6-12-7 2 2-6-7 2 4-7ZM8 9l2 8 3-4Zm24 0-5 4 3 4ZM10 18l4 5 4-1Zm20 0-8 4 4 1Zm-13 9 3 5 3-5Z',
  star: 'M20 5a15 15 0 1 1 0 30 15 15 0 1 1 0-30Zm0 3a12 12 0 1 0 0 24 12 12 0 1 0 0-24Z M20 0l4 15 16 5-16 4-4 16-4-16-16-4 16-5Zm0 15-5 5 5 5 5-5Z',
  keep: 'M4 6h6v6h6V4h8v8h6V6h6v13l-4 2v8l-12 8-12-8v-8l-4-2Zm7 10v3h18v-3Zm6 14 3 2 3-2v-5q-3-7-6 0Z',
  sword: 'M20 1 26 9v16l7-3v7H22v4l2 3-4 3-4-3 2-3v-4H7v-7l7 3V9ZM19 10h2v13h-2Z',
  falcon:
    'M20 2 24 9l-2 13 5-12L40 6l-4 8-8 2 6 2-4 4-6 1 4 2-3 3-3-2 2 8-4 4-4-4 2-8-3 2-3-3 4-2-6-1-4-4 6-2-8-2-4-8 13 4 5 12-2-13Z',
};

// Имена ссылаются на контуры в crests. Например, караван торговцев получает весы.
const factionCrests: Record<FactionId, keyof typeof crests> = {
  player: 'falcon',
  raiders: 'fang',
  beasts: 'fang',
  scavengers: 'stag',
  independents: 'star',
  traders: 'scales',
  mercenarys: 'sword',
  mercenaryGuards: 'keep',
  testAlly: 'stag',
  testNeutral: 'keep',
  testEnemy: 'fang',
};

const question =
  'M8.2 11Q8.2 2 18 2c5.9 0 9.5 3.1 9.5 8.7 0 4.5-2.7 6.4-5.3 8.6-1.6 1.3-2.3 2.4-2.3 4.8v.8h-4.8v-1.4c0-3.4 1.1-5.3 4-7.9 2.3-2 3.2-3 3.2-5.1 0-2.5-1.6-3.9-4.5-3.9-2.8 0-4.5 1.6-4.5 4.4zm6.6 17.4h5.5V34h-5.5z';
const diamond = 'M0 -37 37 0 0 37 -37 0Z M-18.5 -18.5l-5 -5m42 5 5-5m-5 42 5 5m-42-5-5 5';
const groupRadius = 25.5;

// Дуги масштабируются вместе с фишкой, а non-scaling-stroke сохраняет толщину рамки.
function segmentedRim(count: number, coverage: number) {
  const step = (2 * Math.PI) / count;
  const halfGap = (step * (1 - coverage)) / 2;
  const point = (angle: number) =>
    `${(groupRadius * Math.cos(angle)).toFixed(2)} ${(groupRadius * Math.sin(angle)).toFixed(2)}`;
  return Array.from({ length: count }, (_, i) => {
    const start = point(i * step + halfGap);
    const end = point((i + 1) * step - halfGap);
    return `M${start} A${groupRadius} ${groupRadius} 0 0 1 ${end}`;
  }).join(' ');
}

const unknownRim = segmentedRim(4, 0.66);

function UnknownMark() {
  return <path fill="currentColor" d={question} transform="translate(-17 -17) scale(.9444)" />;
}

function PlayerBase(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 32 32" fill="currentColor" {...props}>
      <path d="M1 29V11l8-8h14l8 8v18h-4V12.8L21.3 7H10.7L5 12.8V29Z" />
      <path
        d={crests[factionCrests.player]}
        transform="translate(6.6 10) scale(.47)"
        fillRule="evenodd"
      />
    </svg>
  );
}

const placeIcons = {
  general: PointOfInterest,
  settlement: Settlement,
  dwelling: Dwelling,
  tradingPost: TradingPost,
  service: Service,
  facility: Facility,
  resourceSite: ResourceSite,
  explorationSite: ExplorationSite,
  outpost: Outpost,
  lair: Lair,
  playerBase: PlayerBase,
};

const placeCorners = 'M-13 -22H-22V-13 M-22 13V22H-13 M13 22H22V13';

export function PlaceArt({ category }: { category?: PoiCategory }) {
  if (!category) {
    return (
      <svg className="regionArt" viewBox="-32 -32 64 64" aria-hidden="true">
        <rect x="-30" y="-30" width="60" height="60" className="regionBase" />
        <UnknownMark />
        <path
          className="regionRim"
          d="M-30 -14V-30H-14 M14 -30H30V-14 M30 14V30H14 M-14 30H-30V14"
        />
      </svg>
    );
  }

  const Icon = placeIcons[category];
  return (
    <svg className="regionArt" viewBox="-24 -24 48 48" aria-hidden="true">
      <rect className="regionRim regionPlaceFrame" x="-22" y="-22" width="44" height="44" />
      <path className="regionBase" d={placeCorners} fillOpacity="0" />
      <path className="regionRim" d={placeCorners} />
      <rect className="regionPlaceBadge" x="7" y="-29" width="22" height="22" />
      <Icon x="10" y="-26" width="16" height="16" />
    </svg>
  );
}

export function BattleArt() {
  return (
    <svg className="regionArt" viewBox="-39 -39 78 78" aria-hidden="true">
      <path d={diamond} className="regionBase" />
      <path d={diamond} className="regionRim" />
      <g fill="currentColor" transform="translate(-16 -16) scale(.8)">
        <path d="M3 3 12 6 29 25 33 21 36 24 31.5 28.5 36 33 38 32 39 36 36 39 32 38 33 36 28.5 31.5 24 36 21 33 25 29 6 12Z" />
        <path
          d="m37 3-9 3-17 19-4-4-3 3 4.5 4.5L4 33l-2-1-1 4 3 3 4-1-1-2 4.5-4.5L16 36l3-3-4-4 19-17Z"
          stroke="var(--marker-ink)"
          strokeWidth="2.6"
          paintOrder="stroke"
        />
      </g>
    </svg>
  );
}

/**
 * У неопознанной группы фракция ещё скрыта. Вместо герба рисуем вопросительный знак
 * и прерывистую рамку.
 */
export function GroupArt({
  faction,
  maneuver,
}: {
  faction?: FactionId;
  maneuver?: GroupManeuver['type'];
}) {
  const unknown = faction === undefined;
  return (
    <svg
      className="regionArt"
      data-maneuver={maneuver}
      viewBox="-27.5 -27.5 55 55"
      aria-hidden="true"
    >
      <circle r={groupRadius} className="regionBase" />
      {maneuver &&
        [45, 135, 225, 315].map((angle) => (
          <g key={angle} transform={`rotate(${angle})`}>
            <path className="regionSpike" d="M25 -5.8 39.2 0 25 5.8Z" />
          </g>
        ))}
      {unknown ? (
        <path className="regionRim" d={unknownRim} />
      ) : (
        <circle className="regionRim" r={groupRadius} pathLength="55" />
      )}
      {unknown ? (
        <UnknownMark />
      ) : (
        <path
          className="regionCrest"
          d={crests[factionCrests[faction] ?? 'keep']}
          fill="currentColor"
          fillRule="evenodd"
          transform={
            faction === 'player'
              ? 'scale(.9175) translate(-20 -20)'
              : 'scale(.8) translate(-20 -20)'
          }
        />
      )}
    </svg>
  );
}

const chevrons = { slow: 1, stealth: 1, normal: 2, run: 3, rest: 0 };
export function MotionArrows({ pace }: { pace: keyof typeof chevrons }) {
  if (chevrons[pace] === 0) return null;
  return (
    <svg className="regionMotion" aria-hidden="true" viewBox="-27.5 -27.5 55 55">
      <g>
        {Array.from({ length: chevrons[pace] }, (_, i) => (
          <path
            key={i}
            transform={`translate(${31.6 + 9.5 * i} 0)`}
            d="M0 -9H5.4L12.5 0 5.4 9H0L7.1 0Z"
          />
        ))}
      </g>
    </svg>
  );
}
