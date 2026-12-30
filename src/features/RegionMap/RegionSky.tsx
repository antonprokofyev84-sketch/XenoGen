/**
 * Размещает облака и стаю птиц внутри видимых границ фоновой карты.
 * После каждого пролёта всей стаи выбирает новый путь. Сами анимации заданы
 * в RegionAtmosphere.scss и продолжаются независимо от игровых часов.
 */
import { useState } from 'react';
import type { CSSProperties } from 'react';

import cloud1 from '@/assets/region/cloud-1.webp';
import cloud2 from '@/assets/region/cloud-2.webp';
import cloud3 from '@/assets/region/cloud-3.webp';

import { createFlockRoute } from './flockRoute';

import './RegionAtmosphere.scss';

const clouds = [cloud1, cloud2, cloud3].map((src) => (
  <img key={src} src={src} alt="" draggable={false} />
));

// Смещение относительно ведущей птицы, размах крыльев и период взмаха из Northern Valley.
const birds = [
  [0, 0, 12, 1.15],
  [-15, -8, 11, 0.93],
  [-24, 9, 13, 1.28],
  [-34, -15, 10, 1.04],
  [-43, 13, 11, 1.21],
  [-56, 19, 10, 0.98],
  [-66, -18, 9, 1.33],
].map(([x, y, span, beat]) => (
  <i
    key={x}
    style={
      {
        left: x,
        top: y,
        width: span + 2,
        height: span + 3,
        '--beat': `${beat}s`,
      } as CSSProperties
    }
  />
));

export function RegionSky({ bounds }: { bounds: CSSProperties }) {
  const [route, setRoute] = useState(createFlockRoute);

  return (
    <div className="regionSky" aria-hidden="true" style={bounds}>
      {clouds}
      <div
        className="regionFlight"
        style={{ transform: route.fromRight ? 'scaleX(-1)' : undefined }}
      >
        <div
          className="regionFlock"
          style={
            {
              '--start': `${route.start}cqh`,
              '--end': `${route.end}cqh`,
            } as CSSProperties
          }
          onAnimationIteration={(event) => {
            // События взмахов крыльев также всплывают до стаи.
            if (event.target === event.currentTarget) setRoute(createFlockRoute());
          }}
        >
          {birds}
        </div>
      </div>
    </div>
  );
}
