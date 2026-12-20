import { expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import { resolveNpcSchedules } from '@/systems/npc/npcSchedule';
import { createInitialWorld } from '@/systems/world/initialWorldFactory';
import type { RuntimeSlotAssignments } from '@/types/poiContent.types';

function keeperSchedule(assignments: RuntimeSlotAssignments) {
  const { cells, npcs, poiTemplates } = createInitialDataBundle();
  const templates = {
    inn: poiTemplates.fixtureHub,
    second: { npcSlots: { work: [{ id: 'desk', role: 'Clerk', candidateNpcIds: [] }] } },
  };
  const nodesById = createInitialWorld(
    cells,
    {
      '0-0': [
        { id: 'inn', templateId: 'inn', parentId: '0-0', details: {} },
        { id: 'office', templateId: 'second', parentId: '0-0', details: {} },
      ],
    },
    templates,
  );
  return resolveNpcSchedules({
    nodesById,
    templates,
    npcContent: npcs,
    assignments,
    timeOfDay: 'morning',
    npcsById: {
      fixtureKeeper: { id: 'fixtureKeeper', affection: 10, timesMet: 0, lastDateMet: null },
    },
  }).fixtureKeeper;
}

it('reserves an assigned job before earlier template candidates in other POIs', () => {
  expect(keeperSchedule({})).toEqual({
    state: 'work',
    workplace: { poiId: 'inn', slotId: 'keeper' },
  });
  expect(keeperSchedule({ office: { desk: 'fixtureKeeper' } })).toEqual({
    state: 'work',
    workplace: { poiId: 'office', slotId: 'desk' },
  });
});

it('keeps a personally assigned slot unavailable even if its assignee is absent', () => {
  expect(keeperSchedule({ inn: { keeper: 'fixtureVisitorA' } })).toEqual({ state: 'unplaced' });
});
