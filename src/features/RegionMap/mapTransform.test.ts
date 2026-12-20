import { describe, expect, it } from 'vitest';

import { createMapTransform, screenToWorld, worldToScreen } from './mapTransform';

const region = { width: 1600, height: 1600 };

describe('Region map projection', () => {
  it('keeps the southern edge reachable above the dock, including the bottom right corner', () => {
    const viewport = { width: 1598, height: 802 };
    const transform = createMapTransform(region, viewport);
    const edge = worldToScreen({ x: 1600, y: 1600 }, transform);
    expect(edge.x).toBeCloseTo(viewport.width);
    expect(edge.y).toBeCloseTo(viewport.height);
    expect(screenToWorld(edge, transform)).toEqual({ x: 1600, y: 1600 });
  });
  it('projects the whole logical map into the 16:9 scene', () => {
    const transform = createMapTransform(region, { width: 1600, height: 900 });
    expect(worldToScreen({ x: 0, y: 0 }, transform)).toEqual({ x: 0, y: 0 });
    expect(worldToScreen({ x: 800, y: 800 }, transform)).toEqual({ x: 800, y: 450 });
    expect(worldToScreen({ x: 1600, y: 1600 }, transform)).toEqual({ x: 1600, y: 900 });
  });

  it('uses the same vertical compression for displacement and the scouting ellipse', () => {
    const transform = createMapTransform(region, { width: 1600, height: 900 });
    const center = worldToScreen({ x: 800, y: 800 }, transform);
    const right = worldToScreen({ x: 1040, y: 800 }, transform);
    const down = worldToScreen({ x: 800, y: 1040 }, transform);
    expect(right.x - center.x).toBe(240);
    expect(down.y - center.y).toBe(135);
  });

  it('fits a non-16:9 container without stretching and centers the projected map', () => {
    const transform = createMapTransform(region, { width: 800, height: 800 });
    expect(worldToScreen({ x: 0, y: 0 }, transform)).toEqual({ x: 0, y: 175 });
    expect(worldToScreen({ x: 1600, y: 1600 }, transform)).toEqual({ x: 800, y: 625 });
  });

  it.each([
    { width: 1600, height: 900 },
    { width: 1920, height: 1080 },
    { width: 1280, height: 900 },
    { width: 900, height: 1200 },
  ])('maps clicks back to their world positions in a $width × $height container', (viewport) => {
    const transform = createMapTransform(region, viewport);
    for (const point of [
      { x: 688, y: 832 },
      { x: 1136, y: 1104 },
      { x: 1600, y: 1600 },
    ]) {
      const actual = screenToWorld(worldToScreen(point, transform), transform);
      expect(actual.x).toBeCloseTo(point.x);
      expect(actual.y).toBeCloseTo(point.y);
    }
  });
});
