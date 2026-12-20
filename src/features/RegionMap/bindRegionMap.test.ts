import { afterEach, expect, it, vi } from 'vitest';

import { RegionController } from '@/features/RegionMap/RegionController';
import { bindRegionMap } from '@/features/RegionMap/bindRegionMap';
import { useGameState } from '@/state/useGameState';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { configureGameRng } from '@/systems/rolls/rng';

afterEach(() => {
  vi.unstubAllGlobals();
  configureGameRng({ mode: 'random' });
});

it('releases RAF, resize and keyboard/visibility handlers across repeated screen visits', () => {
  configureGameRng({ mode: 'seeded', seed: 812 });
  useGameState.setState(useGameState.getInitialState(), true);
  useGameState.getState().characters.actions.resetProtagonist();
  useGameState.getState().world.actions.startNewGame();
  const callbacks = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callbacks.set(++nextId, callback);
    return nextId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));
  const tick = (timestamp: number) => {
    const pending = [...callbacks.values()];
    callbacks.clear();
    for (const callback of pending) callback(timestamp);
  };
  const body = {};
  const ground = {};
  const poi = {};
  const hudButton = {};
  const surface = {
    clientWidth: 1280,
    clientHeight: 720,
    contains: (target: unknown) => target === ground || target === poi,
  } as unknown as HTMLElement;
  const doc = Object.assign(new EventTarget(), { body, hidden: false });
  const changeVisibility = (hidden: boolean, timestamp: number) => {
    doc.hidden = hidden;
    const event = new Event('visibilitychange');
    Object.defineProperty(event, 'timeStamp', { value: timestamp });
    doc.dispatchEvent(event);
  };
  // Node EventTarget не реализует DOM-фазы capture/bubble; здесь нужен один канал окна.
  const keyboard = new EventTarget();
  const win = {
    addEventListener: (type: string, callback: EventListener) =>
      keyboard.addEventListener(type, callback),
    removeEventListener: (type: string, callback: EventListener) =>
      keyboard.removeEventListener(type, callback),
    dispatchEvent: (event: Event) => keyboard.dispatchEvent(event),
  };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  const activeObservers = new Set<ResizeObserverCallback>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe = () => activeObservers.add(this.callback);
      disconnect = () => activeObservers.delete(this.callback);
    },
  );
  const key = (type: string, target: unknown, repeat = false, code = 'Space') => {
    const event = new Event(type, { cancelable: true });
    Object.defineProperties(event, {
      target: { value: target },
      code: { value: code },
      repeat: { value: repeat },
      timeStamp: { value: 100 },
    });
    win.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const controller = new RegionController(
    createRegionSimulation(useGameState.getState()),
    () => null,
  );
  const toggle = vi.spyOn(controller, 'togglePause');
  const navigate = vi.spyOn(controller, 'navigate').mockImplementation(() => {});
  const pause = vi.spyOn(controller, 'pause');
  const render = vi.fn();
  const resize = vi.fn();
  for (let visit = 0; visit < 5; visit++) {
    const cleanup = bindRegionMap(surface, controller, render, resize);
    expect(callbacks.size).toBe(1);
    expect(activeObservers.size).toBe(1);
    expect(resize).toHaveBeenLastCalledWith({ width: 1280, height: 720 });
    for (const callback of activeObservers) {
      callback(
        [{ contentRect: { width: 960, height: 540 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    }
    expect(resize).toHaveBeenLastCalledWith({ width: 960, height: 540 });
    toggle.mockClear();
    expect(key('keydown', ground)).toBe(true);
    expect(key('keydown', ground, true)).toBe(true);
    expect(key('keyup', ground)).toBe(true);
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(key('keydown', poi)).toBe(true);
    expect(key('keyup', poi)).toBe(true);
    expect(key('keydown', body)).toBe(true);
    expect(key('keydown', hudButton)).toBe(false);
    expect(key('keyup', hudButton)).toBe(false);
    expect(key('keydown', ground, false, 'Enter')).toBe(false);
    expect(toggle).toHaveBeenCalledTimes(3);
    key('keydown', ground, false, 'KeyR');
    expect(controller.hud.getState().travelMode).toBe('normal');
    key('keydown', body, false, 'KeyI');
    key('keydown', body, false, 'KeyM');
    expect(navigate.mock.calls).toEqual([
      ['characterDetails', 100],
      ['strategicMap', 100],
    ]);
    navigate.mockClear();
    const before = controller.getSimulation().currentTime;
    controller.moveToPoint({ x: 1400, y: 1300 }, 100);
    tick(150);
    pause.mockClear();
    changeVisibility(true, 175);
    expect(pause).toHaveBeenCalledExactlyOnceWith(175);
    expect(controller.hud.getState().paused).toBe(true);
    const time = controller.getSimulation().currentTime;
    // На ×1 за 75 мс проходит 11,25 игровой секунды, включая 25 мс после кадра.
    expect(time - before).toBe(11_250);
    tick(500_000);
    expect(controller.getSimulation().currentTime).toBe(time);
    expect(callbacks.size).toBe(1);
    changeVisibility(false, 500_000);
    expect(controller.hud.getState().paused).toBe(true);
    cleanup();
    key('keydown', body, false, 'KeyI');
    expect(navigate).not.toHaveBeenCalled();
    expect(activeObservers.size).toBe(0);
    expect(callbacks.size).toBe(0);
    toggle.mockClear();
    pause.mockClear();
    changeVisibility(true, 500_100);
    expect(key('keydown', ground)).toBe(false);
    expect(key('keyup', ground)).toBe(false);
    expect(toggle).not.toHaveBeenCalled();
    expect(pause).not.toHaveBeenCalled();
    doc.hidden = false;
  }
});
