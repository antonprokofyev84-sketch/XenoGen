import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  GAME_MINUTES_PER_REAL_SECOND,
  PLAYER_REGION_SPEED,
  REGION_GROUND_CANCEL_DISTANCE,
  REGION_POI_CONTACT_DISTANCE,
} from '@/data/region.rules';
import { regionDistance } from '@/systems/region/movement';
import { stepRegion } from '@/systems/region/stepRegion';
import { testRegionSimulation } from '@/systems/region/testGroup';
import type { RegionSimulation } from '@/types/region.types';

import { RegionController } from './RegionController';

function simulation(): RegionSimulation {
  return testRegionSimulation({
    currentTime: new Date('2069-05-10T08:00:00').getTime(),
    pois: {
      hub: {
        templateId: 'fixtureHub',
        lifetimeDaysLeft: null,
        position: { x: 1000, y: 1000 },
        discoveryState: 'revealed',
        discoveryDifficulty: 0,
      },
    },
  });
}

function controller(initial = simulation()) {
  const synchronize = vi.fn((snapshot: RegionSimulation) => ({
    simulation: structuredClone(snapshot),
  }));
  return { instance: new RegionController(initial, synchronize), synchronize };
}

afterEach(() => vi.unstubAllGlobals());

describe('Region movement and fixed steps', () => {
  it.each([1, 2, 4] as const)('uses the input timestamp for turns and pauses at ×%i', (speed) => {
    for (const fps of [30, 60, 120, 144]) {
      let tick: FrameRequestCallback;
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        tick = callback;
        return 1;
      });
      const { instance } = controller();
      instance.start(() => {});
      instance.setSpeed(speed, 0);
      instance.moveToPoint({ x: 1100, y: 100 }, 0);
      let i = 0;
      // start registers the first frame synchronously, each frame registers the next.
      for (; (i * 1000) / fps < 101; i++) tick!((i * 1000) / fps);
      const x = 100 + 0.101 * speed * GAME_MINUTES_PER_REAL_SECOND * PLAYER_REGION_SPEED;
      instance.moveToPoint({ x, y: 1300 }, 101);
      // The same RAF chain remains active after the turn.
      for (; i < fps; i++) tick!((i * 1000) / fps);
      instance.pause(1000);
      expect(instance.getSimulation().partyPosition.x).toBeCloseTo(x, 8);
      expect(instance.getSimulation().partyPosition.y).toBeCloseTo(
        100 + 0.899 * speed * GAME_MINUTES_PER_REAL_SECOND * PLAYER_REGION_SPEED,
        8,
      );
    }
  });
  it('keeps the previous mode when arrival stops time before the mode command', () => {
    let tick: FrameRequestCallback;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      tick = callback;
      return 1;
    });
    const { instance } = controller();
    instance.moveToPoint({ x: 130, y: 100 });
    instance.start(() => {});
    // start синхронно зарегистрировал первый кадр.
    tick!(0);
    instance.setTravelMode('stealth', 1000);
    expect(instance.hud.getState()).toMatchObject({ paused: true, travelMode: 'normal' });
    expect(instance.getSimulation().partyPosition.x).toBe(130);
  });
  it('moves a fractional interval at the old pace before a timestamped mode change', () => {
    let tick: FrameRequestCallback;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      tick = callback;
      return 1;
    });
    const sim = simulation();
    sim.members = [{ id: 'a', name: 'A', stamina: 10, maxStamina: 10 }];
    const { instance } = controller(sim);
    instance.moveToPoint({ x: 1200, y: 100 });
    instance.start(() => {});
    // start синхронно зарегистрировал callback, используемый этим сценарием.
    tick!(0);
    instance.setTravelMode('stealth', 20);
    expect(instance.getSimulation().partyPosition.x).toBeCloseTo(100 + 0.05 * PLAYER_REGION_SPEED);
    // Предыдущий кадр зарегистрировал следующий callback.
    tick!(60);
    expect(instance.getSimulation().partyPosition.x).toBeCloseTo(
      100 + (0.05 + 0.1 * 0.65) * PLAYER_REGION_SPEED,
    );
    expect(instance.getSimulation().members[0].stamina).toBe(10);
  });
  it.each([30, 60, 120, 144])('keeps elapsed time across speed changes at %i FPS', (fps) => {
    let tick: FrameRequestCallback;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      tick = callback;
      return 1;
    });
    const { instance } = controller();
    instance.moveToPoint({ x: 1300, y: 100 });
    instance.start(() => {});
    for (let i = 0; i <= 3 * fps; i++) {
      // start registers the first callback synchronously.
      tick!((i * 1000) / fps);
      if (i > 0 && i < 3 * fps && (i * 3) % fps === 0)
        instance.setSpeed(((i * 3) / fps) % 2 === 1 ? 2 : 1);
    }
    instance.pause(3000);
    expect(instance.getSimulation().partyPosition.x).toBeCloseTo(
      100 + (13 / 3) * GAME_MINUTES_PER_REAL_SECOND * PLAYER_REGION_SPEED,
    );
  });
  it('charges the interval before a speed command at the previous speed', () => {
    let tick: FrameRequestCallback;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      tick = callback;
      return 1;
    });
    const { instance } = controller();
    instance.moveToPoint({ x: 1200, y: 100 });
    instance.start(() => {});
    // start immediately registers the callback.
    tick!(0);
    instance.setSpeed(4, 40);
    // The callback registers its successor synchronously.
    tick!(80);
    expect(instance.getSimulation().partyPosition.x).toBeCloseTo(100 + 0.5 * PLAYER_REGION_SPEED);
  });
  it('keeps fractional steps across repeated destination changes', () => {
    const { instance } = controller();
    for (let i = 0; i < 10; i++) {
      instance.moveToPoint({ x: 1300 + i, y: 100 });
      instance.advance(0.09 / GAME_MINUTES_PER_REAL_SECOND);
    }
    expect(instance.getSimulation().partyPosition.x).toBeCloseTo(100 + 0.9 * PLAYER_REGION_SPEED);
  });
  it('moves diagonally by speed × game minutes in uncompressed coordinates', () => {
    const snapshot = simulation();
    const start = { ...snapshot.partyPosition };
    snapshot.partyActivity = { type: 'point', position: { x: 1000, y: 1000 } };
    stepRegion(snapshot, 2);
    expect(regionDistance(start, snapshot.partyPosition)).toBeCloseTo(PLAYER_REGION_SPEED * 2);
    expect(snapshot.partyPosition.x).toBeCloseTo(snapshot.partyPosition.y);
  });

  it('reports the first POI contact inside a step and consumes only the time to contact', () => {
    const snapshot = simulation();
    snapshot.partyPosition = { x: 900, y: 1000 };
    snapshot.partyActivity = { type: 'poi', poiId: 'hub' };
    const time = snapshot.currentTime;
    const result = stepRegion(snapshot, 5);
    expect(snapshot.partyPosition).toEqual({ x: 1000 - REGION_POI_CONTACT_DISTANCE, y: 1000 });
    expect(result.minutes).toBeCloseTo((100 - REGION_POI_CONTACT_DISTANCE) / PLAYER_REGION_SPEED);
    expect(snapshot.currentTime - time).toBeCloseTo(result.minutes * 60_000);
    expect(result.pauseReason).toEqual({ type: 'arrived', target: { type: 'poi', poiId: 'hub' } });
  });

  it.each([30, 60, 120, 144])('matches a single large frame at %i FPS', (fps) => {
    const large = controller();
    const small = controller();
    const destination = { x: 1400, y: 1300 };
    large.instance.moveToPoint(destination);
    small.instance.moveToPoint(destination);
    large.instance.advance(5);
    for (let frame = 0; frame < 5 * fps; frame++) small.instance.advance(1 / fps);
    expect(small.instance.getSimulation()).toEqual(large.instance.getSimulation());
    expect(large.synchronize).not.toHaveBeenCalled();
    expect(small.synchronize).not.toHaveBeenCalled();
  });

  it('keeps the current frame on POI selection, a pace change and a click underfoot', () => {
    const { instance } = controller();
    instance.moveToPoint({ x: 1300, y: 100 }, 0);
    instance.moveToPoi('hub', 300 / GAME_MINUTES_PER_REAL_SECOND);
    const atTurn = instance.getRenderFrame().partyPosition;
    expect(atTurn.x).toBeCloseTo(100 + 0.2 * PLAYER_REGION_SPEED);
    instance.setTravelMode('stealth', 320 / GAME_MINUTES_PER_REAL_SECOND);
    const duringTurn = instance.getRenderFrame().partyPosition;
    expect(duringTurn.x).toBeCloseTo(100 + 0.22 * PLAYER_REGION_SPEED);
    instance.moveToPoint(duringTurn, 320 / GAME_MINUTES_PER_REAL_SECOND);
    expect(instance.hud.getState()).toMatchObject({ paused: true, target: null });
    expect(instance.getRenderFrame().partyPosition).toEqual(duringTurn);
  });

  it('interpolates between fixed steps and freezes the visible position during manual pause', () => {
    const { instance } = controller();
    instance.moveToPoint({ x: 1000, y: 100 });
    instance.advance(0.15 / GAME_MINUTES_PER_REAL_SECOND);
    const visible = instance.getRenderFrame().partyPosition;
    expect(visible.x).toBeCloseTo(100 + PLAYER_REGION_SPEED * 0.05);
    expect(instance.getSimulation().partyPosition.x).toBeCloseTo(100 + PLAYER_REGION_SPEED * 0.1);
    instance.pause();
    const time = instance.getSimulation().currentTime;
    instance.advance(1000);
    expect(instance.getRenderFrame().partyPosition).toEqual(visible);
    expect(instance.getSimulation().currentTime).toBe(time);
    instance.togglePause();
    expect(instance.getRenderFrame().partyPosition).toEqual(visible);
    instance.advance(0.1);
    expect(instance.getRenderFrame().partyPosition.x).toBeGreaterThan(visible.x);
  });

  it('stops exactly at the chosen point and discards the frame time after arrival', () => {
    const { instance } = controller();
    const time = instance.getSimulation().currentTime;
    instance.moveToPoint({ x: 150, y: 100 });
    instance.advance(10);
    expect(instance.getSimulation().partyPosition).toEqual({ x: 150, y: 100 });
    expect(instance.getSimulation().currentTime - time).toBeCloseTo(
      (50 / PLAYER_REGION_SPEED) * 60_000,
    );
    expect(instance.getRenderFrame().partyPosition).toEqual({ x: 150, y: 100 });
    expect(instance.hud.getState()).toMatchObject({ paused: true, target: null });
  });

  it('replaces a route and cancels it by a click underfoot, allowing time to run while standing', () => {
    const { instance } = controller();
    instance.moveToPoint({ x: 1000, y: 100 });
    instance.advance(1);
    const current = { ...instance.getSimulation().partyPosition };
    instance.moveToPoint({ x: current.x, y: 1000 });
    instance.advance(1);
    expect(instance.getSimulation().partyPosition.x).toBeCloseTo(current.x);
    const stopped = { ...instance.getSimulation().partyPosition };
    instance.moveToPoint({ x: stopped.x + REGION_GROUND_CANCEL_DISTANCE, y: stopped.y });
    expect(instance.hud.getState()).toMatchObject({ paused: true, target: null });
    const time = instance.getSimulation().currentTime;
    instance.setSpeed(4);
    instance.advance(2);
    expect(instance.getSimulation().partyPosition).toEqual(stopped);
    expect(instance.getSimulation().currentTime).toBe(
      time + 8 * GAME_MINUTES_PER_REAL_SECOND * 60_000,
    );
  });

  it('changes speed without changing the route, and resumes the last speed after a pause', () => {
    const { instance } = controller();
    instance.moveToPoint({ x: 1600, y: 100 });
    instance.advance(1);
    const first = instance.getSimulation().partyPosition.x;
    instance.setSpeed(4);
    instance.advance(1);
    expect(instance.getSimulation().partyPosition.x - first).toBeCloseTo(
      PLAYER_REGION_SPEED * GAME_MINUTES_PER_REAL_SECOND * 4,
    );
    expect(instance.hud.getState().target).toEqual({
      type: 'point',
      position: { x: 1600, y: 100 },
    });
    instance.pause();
    instance.togglePause();
    expect(instance.hud.getState()).toMatchObject({ paused: false, speed: 4 });
  });

  it('clamps a ground destination and rejects non-finite points or undiscovered POIs', () => {
    const { instance } = controller();
    instance.moveToPoint({ x: Infinity, y: 20 });
    instance.moveToPoi('missing');
    expect(instance.hud.getState()).toMatchObject({ paused: true, target: null });
    instance.moveToPoint({ x: -40, y: 3000 });
    expect(instance.hud.getState().target).toEqual({ type: 'point', position: { x: 0, y: 1600 } });
    const active = instance.hud.getState();
    instance.moveToPoi('missing');
    expect(instance.hud.getState()).toBe(active);
    const hidden = simulation();
    hidden.pois.hub.discoveryState = 'hidden';
    const invisible = controller(hidden).instance;
    invisible.moveToPoi('hub');
    expect(invisible.hud.getState()).toMatchObject({ paused: true, target: null });
  });

  it('keeps an arrival in the unfinished step ahead of a new route command', () => {
    const initial = simulation();
    const time = initial.currentTime;
    initial.pois.hub.position = {
      x: initial.partyPosition.x + REGION_POI_CONTACT_DISTANCE + PLAYER_REGION_SPEED * 0.05,
      y: initial.partyPosition.y,
    };
    const { instance } = controller(initial);
    instance.moveToPoi('hub', 0);
    instance.moveToPoint({ x: 500, y: 500 }, 30);
    expect(instance.hud.getState()).toMatchObject({
      paused: true,
      arrivedPoiId: 'hub',
      target: null,
    });
    expect(instance.getSimulation().currentTime).toBe(time + 3000);
  });

  it('starts moving just outside contact range and stops at the exact vertical boundary', () => {
    const initial = simulation();
    initial.pois.hub.position = { x: 100, y: 100 + REGION_POI_CONTACT_DISTANCE + 1 };
    const { instance } = controller(initial);
    instance.moveToPoi('hub');
    expect(instance.hud.getState()).toMatchObject({ paused: false, arrivedPoiId: null });
    instance.advance(0.1);
    expect(instance.getSimulation().partyPosition).toEqual({ x: 100, y: 101 });
    expect(instance.hud.getState()).toMatchObject({ paused: true, arrivedPoiId: 'hub' });
  });

  it.each([
    { offset: 0, contact: true },
    { offset: 1e-7, contact: true },
    { offset: 1.1e-7, contact: false },
  ])(
    'checks the contact boundary at offset $offset without advancing time',
    ({ offset, contact }) => {
      const initial = simulation();
      initial.partyPosition = { x: 0, y: 1000 };
      initial.pois.hub.position = { x: REGION_POI_CONTACT_DISTANCE + offset, y: 1000 };
      const { instance, synchronize } = controller(initial);
      const time = initial.currentTime;
      instance.moveToPoi('hub');
      expect(instance.hud.getState()).toMatchObject({
        paused: contact,
        target: contact ? null : { type: 'poi', poiId: 'hub' },
        arrivedPoiId: contact ? 'hub' : null,
      });
      expect(instance.getSimulation().currentTime).toBe(time);
      expect(instance.getSimulation().partyPosition).toEqual({ x: 0, y: 1000 });
      expect(synchronize).not.toHaveBeenCalled();
    },
  );

  it('splits a fixed step at a time slot boundary and continues after synchronization', () => {
    const initial = simulation();
    initial.currentTime = new Date('2069-05-10T11:59:59').getTime();
    const { instance, synchronize } = controller(initial);
    const time = initial.currentTime;
    instance.moveToPoint({ x: 1500, y: 100 });
    instance.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
    expect(synchronize).toHaveBeenCalledTimes(1);
    // Сохраняем аргумент внутри spy: следующая часть шага меняет только возвращённую копию.
    expect(synchronize.mock.calls[0][0].currentTime).toBe(time + 1000);
    expect(instance.getSimulation().currentTime).toBe(time + 6000);
    expect(instance.getSimulation().partyPosition.x).toBeCloseTo(100 + PLAYER_REGION_SPEED * 0.1);
  });

  it('uses one synchronization when contact and midnight coincide', () => {
    const initial = simulation();
    initial.currentTime = new Date('2069-05-10T23:59:59').getTime();
    initial.pois.hub.position = {
      x: 100 + REGION_POI_CONTACT_DISTANCE + PLAYER_REGION_SPEED / 60,
      y: 100,
    };
    const { instance, synchronize } = controller(initial);
    const time = initial.currentTime;
    instance.moveToPoi('hub');
    instance.advance(0.2);
    expect(synchronize).toHaveBeenCalledTimes(1);
    expect(instance.getSimulation().currentTime).toBe(time + 1000);
    expect(instance.hud.getState()).toMatchObject({ paused: true, arrivedPoiId: 'hub' });
  });

  it('updates the live HUD by displayed minutes rather than by frames', () => {
    const { instance, synchronize } = controller();
    instance.moveToPoint({ x: 1400, y: 1300 });
    const updates = vi.fn();
    const unsubscribe = instance.hud.subscribe(updates);
    for (let frame = 0; frame < 300; frame++) instance.advance(1 / 60);
    unsubscribe();
    expect(updates).toHaveBeenCalledTimes(12);
    expect(synchronize).not.toHaveBeenCalled();
  });

  it('cancels its single RAF and ignores elapsed real time while the tab is paused', () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let id = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callbacks.set(++id, callback);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (value: number) => callbacks.delete(value));
    const tick = (time: number) => {
      const [key, callback] = [...callbacks.entries()][0];
      callbacks.delete(key);
      callback(time);
    };
    const { instance } = controller();
    const render = vi.fn();
    instance.start(render);
    instance.moveToPoint({ x: 1400, y: 1300 });
    tick(0);
    tick(150);
    instance.pause();
    render.mockClear();
    const time = instance.getSimulation().currentTime;
    tick(500_000);
    expect(render).not.toHaveBeenCalled();
    expect(instance.getSimulation().currentTime).toBe(time);
    instance.togglePause();
    tick(500_016);
    expect(render).toHaveBeenCalledTimes(1);
    expect(instance.getSimulation().currentTime).toBe(time);

    // Автопауза наступает внутри кадра. Последний кадр пути должен попасть на карту.
    const destination = { x: 130, y: 100 };
    instance.moveToPoint(destination);
    tick(501_016);
    expect(render).toHaveBeenLastCalledWith(
      expect.objectContaining({ partyPosition: destination, target: null }),
    );
    render.mockClear();
    tick(502_016);
    expect(render).not.toHaveBeenCalled();
    expect(callbacks.size).toBe(1);
    instance.stop();
    expect(callbacks.size).toBe(0);
    instance.start(render);
    expect(callbacks.size).toBe(1);
    instance.stop();
    expect(callbacks.size).toBe(0);
  });
});
