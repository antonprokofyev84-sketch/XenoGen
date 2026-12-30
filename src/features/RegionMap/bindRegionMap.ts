/**
 * Подключает контроллер к браузеру на время одного открытия карты. Следит за
 * размером игровой области, ставит карту на паузу в скрытой вкладке и передаёт
 * клавиши управления. Время игровых событий определяет RegionController.
 */
import type { RegionDestinationScreen, RegionSize } from '@/types/region.types';

import type { RegionController, RegionRenderFrame } from './RegionController';

/**
 * Возвращает функцию для useLayoutEffect. Она останавливает отрисовку и снимает
 * все подписки, чтобы после повторного открытия команда не исполнялась дважды.
 */
export function bindRegionMap(
  surface: HTMLElement,
  controller: RegionController,
  render: (frame: RegionRenderFrame) => void,
  resize: (size: RegionSize) => void,
): () => void {
  resize({ width: surface.clientWidth, height: surface.clientHeight });
  const observer = new ResizeObserver(([entry]) => {
    resize({ width: entry.contentRect.width, height: entry.contentRect.height });
  });
  observer.observe(surface);
  const isMapKey = (event: KeyboardEvent) => {
    const target = event.target as Element;
    return (
      (event.code === 'Space' || event.key === ' ') &&
      (target === document.body || surface.contains(target))
    );
  };

  const onVisibilityChange = (event: Event) => {
    if (document.hidden) controller.pause(event.timeStamp);
  };

  const mapScreens = new Map<string, RegionDestinationScreen>([
    ['KeyI', 'characterDetails'],
    ['KeyM', 'strategicMap'],
  ] as const);

  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (event.ctrlKey || event.metaKey || event.altKey || target.tagName === 'INPUT') return;
    const screen = mapScreens.get(event.code);
    if (screen) {
      if (!event.repeat) controller.navigate(screen, event.timeStamp);
      return;
    }
    // HUD сохраняет обычную клавиатурную активацию; пробел карты управляет паузой.
    if (!isMapKey(event)) return;
    event.preventDefault();
    if (!event.repeat) controller.togglePause(event.timeStamp);
  };
  const onKeyUp = (event: KeyboardEvent) => {
    // Не допускаем нативный click земли или POI после переключения паузы.
    if (isMapKey(event)) event.preventDefault();
  };
  controller.start(render);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  return () => {
    controller.stop();
    observer.disconnect();
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('keyup', onKeyUp, true);
  };
}
