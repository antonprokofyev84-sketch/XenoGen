import { expect, it } from 'vitest';

import { mergeDefinitionMaps } from '@/data/initial/mergeDefinitionMaps';

it('assembles all definitions with distinct IDs', () => {
  const authored = { inspect: { label: 'Inspect' } };
  const system = { leave: { label: 'Leave' } };

  const definitions = mergeDefinitionMaps('ACTION_DEFINITIONS', authored, system);

  expect(definitions).toEqual({ inspect: authored.inspect, leave: system.leave });
});

it('reports the registry and ID when two sources define the same key', () => {
  const authored = { 'system:poiClosed': { narrative: ['Authored scene.'] } };
  const system = { 'system:poiClosed': { narrative: ['The POI is closed.'] } };

  expect(() => mergeDefinitionMaps('FRAME_DEFINITIONS', authored, system)).toThrow(
    'FRAME_DEFINITIONS: повторяющийся ID "system:poiClosed"',
  );
});
