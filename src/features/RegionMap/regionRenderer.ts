/**
 * Перемещает фишки, эффекты POI, круг разведки и цель пути между обновлениями React.
 * RegionController отдаёт положения в координатах региона. Здесь переводим их
 * в пиксели и обновляем стили элементов, которые уже создал RegionMap.tsx.
 */
import type { RegionRenderFrame } from './RegionController';
import type { MapTransform } from './mapTransform';
import { worldToScreen } from './mapTransform';

interface RegionRenderElements {
  party: HTMLElement;
  radius: HTMLElement;
  destination: HTMLElement;
  pois: Map<string, HTMLElement>;
  effects: Map<string, HTMLElement>;
}

const position = (point: RegionRenderFrame['partyPosition']) =>
  `translate3d(${point.x}px, ${point.y}px, 0) translate(-50%, -50%)`;
const placeMarker = (element: HTMLElement, point: RegionRenderFrame['partyPosition']) => {
  element.style.setProperty('--x', point.x + 'px');
  element.style.setProperty('--y', point.y + 'px');
};
const pointTo = (element: HTMLElement, end: RegionRenderFrame['partyPosition']) => {
  element.style.setProperty('--to-x', end.x + 'px');
  element.style.setProperty('--to-y', end.y + 'px');
};

/** Эффект может быть виден и у скрытого POI, пока у него ещё нет фишки. */
function renderPoiMarkers(
  elements: RegionRenderElements,
  positions: RegionRenderFrame['poiPositions'],
  transform: MapTransform,
): void {
  for (const [id, point] of Object.entries(positions)) {
    const medallion = elements.pois.get(id);
    const effect = elements.effects.get(id);
    if (!medallion && !effect) continue;
    const anchor = worldToScreen(point, transform);
    if (effect) effect.style.transform = position(anchor);
    if (!medallion) continue;
    placeMarker(medallion, anchor);
    if (point.velocity) {
      medallion.style.setProperty('--dx', point.velocity.x * transform.scale + 'px');
      medallion.style.setProperty(
        '--dy',
        point.velocity.y * transform.scale * transform.verticalScale + 'px',
      );
    }
  }
}

/** Стрелки, знак и подпись фишки используют один экранный центр. */
export function renderRegionFrame(
  elements: RegionRenderElements,
  frame: RegionRenderFrame,
  transform: MapTransform,
): void {
  const party = worldToScreen(frame.partyPosition, transform);
  placeMarker(elements.party, party);
  elements.radius.style.transform = position(party);
  renderPoiMarkers(elements, frame.poiPositions, transform);
  const { target } = frame;
  elements.destination.hidden = target?.type !== 'point';
  if (!target) return;
  const end = worldToScreen(
    target.type === 'point' ? target.position : frame.poiPositions[target.poiId],
    transform,
  );
  pointTo(elements.party, end);
  if (target.type === 'point') elements.destination.style.transform = position(end);
}
