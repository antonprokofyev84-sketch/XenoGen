import type { ReactElement, Ref } from 'react';

import type { RegionMapEffect, RegionPoint } from '@/types/region.types';

/** У каждого типа из данных должна быть своя разметка. Анимации заданы в RegionAtmosphere.scss. */
const effectArt = {
  smoke: (
    <>
      <i />
      <i />
      <i />
      <i />
      <i />
    </>
  ),
} satisfies Record<RegionMapEffect['type'], ReactElement>;

type RegionEffectProps = { type: RegionMapEffect['type'] } & (
  | { ref: Ref<HTMLSpanElement>; battleCenter?: never }
  | { ref?: never; battleCenter: RegionPoint }
);

/** Центр боя неподвижен. Для POI regionRenderer обновляет позицию эффекта на каждом кадре. */
export function RegionEffect({ type, ref, battleCenter }: RegionEffectProps) {
  return (
    <span
      className="regionEffect"
      ref={ref}
      data-effect={type}
      data-source={battleCenter ? 'battle' : 'poi'}
      style={battleCenter && { left: battleCenter.x, top: battleCenter.y }}
    >
      {effectArt[type]}
    </span>
  );
}
