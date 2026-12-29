import { describe, expect, it } from 'vitest';

import { regionPoiPresentation } from '@/systems/region/groupPresentation';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { createTestGroup, testObservation } from '@/systems/region/testGroup';
import { resolveRegionPoiName } from '@/systems/world/locationPresentation';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { GroupReaction } from '@/types/groupReaction.types';
import type { RegionPoi } from '@/types/region.types';

const position = { x: 0, y: 0 };

function patrol(reaction: GroupReaction | null) {
  const poi = {
    templateId: 'fixturePatrol',
    position,
    discoveryState: 'revealed',
    discoveryDifficulty: 0,
    lifetimeDaysLeft: null,
    ...createTestGroup({
      reputation: 80,
      longTermGoal: { type: 'patrol', anchor: { type: 'point', position }, radius: 220 },
    }),
  } satisfies RegionPoi;
  if (reaction) {
    poi.group.awareness.observations[PLAYER_REGION_ACTOR_ID] = testObservation(
      { x: 100, y: 100 },
      scriptedDecision(reaction),
    );
  }
  return poi;
}

function marker(poi: RegionPoi) {
  return regionPoiPresentation({
    cellId: '0-0',
    pois: { patrol: poi },
    activeBattles: [],
    currentTime: 0,
  }).medallions[0];
}

describe('Group medallion information', () => {
  it.each([
    [-51, 'enemy'],
    [-50, 'enemy'],
    [-49, 'neutral'],
    [49, 'neutral'],
    [50, 'ally'],
    [51, 'ally'],
  ] as const)('shows reputation %i as %s on a revealed group', (reputation, relation) => {
    const poi = patrol(null);
    poi.group.reputation = reputation;
    expect(marker(poi).relation).toBe(relation);
  });

  it('distinguishes avoiding the player, active flight and waiting for a battle', () => {
    const poi = patrol(null);
    const { awareness } = poi.group;
    awareness.observations.$player = testObservation(position, {
      intent: 'hostile',
      action: 'avoid',
    });
    expect(marker(poi).hint).toBe('Avoiding you · Patrolling');
    awareness.observations.$player = testObservation(position, {
      intent: 'neutral',
      action: 'neutral',
      chaseResponse: 'flee',
      threat: 'proximity',
    });
    awareness.maneuver = { type: 'flee', task: 'evade' };
    expect(marker(poi).hint).toBe('Frightened · Fleeing');
    delete awareness.observations.$player.threat;
    awareness.maneuver = { type: 'ordinary' };
    expect(marker(poi).hint).toBe('Avoiding you · Patrolling');
    awareness.observations.$player.ignoreUntil = 5 * 60_000;
    awareness.maneuver = { type: 'waitForBattle', targetId: 'hunter' };
    expect(marker(poi)).toMatchObject({
      hint: 'Alerted · Waiting for the battle to end',
      maneuver: 'waitForBattle',
    });
  });

  it('does not turn NPC-only awareness into an alert about the player', () => {
    const poi = patrol('aggressive');
    const { observations } = poi.group.awareness;
    observations.caravan = observations[PLAYER_REGION_ACTOR_ID];
    delete observations[PLAYER_REGION_ACTOR_ID];
    expect(marker(poi)).toMatchObject({ hint: 'Patrolling', relation: 'ally' });
  });

  it.each([
    [null, 'Patrolling', 'ally'],
    ['neutral', 'Alerted · Patrolling', 'ally'],
    ['aggressive', 'Aggressive · Patrolling', 'enemy'],
    ['cowardly', 'Frightened · Patrolling', 'ally'],
  ] as const)(
    'shows the hint and relation for %s with a friendly faction',
    (reaction, hint, relation) => {
      expect(marker(patrol(reaction))).toMatchObject({ hint, relation, maneuver: 'ordinary' });
    },
  );

  it('distinguishes pursuit of the player from other activity without exposing an NPC identity', () => {
    const poi = patrol('aggressive');
    const { awareness } = poi.group;
    awareness.maneuver = {
      type: 'pursue',
      task: 'moveToLastKnown',
      targetId: PLAYER_REGION_ACTOR_ID,
    };
    expect(marker(poi)).toMatchObject({ hint: 'Aggressive · Pursuing you', pace: 'run' });
    awareness.observations.hiddenNpc = testObservation(
      { x: 100, y: 100 },
      scriptedDecision('aggressive'),
    );
    awareness.maneuver.targetId = 'hiddenNpc';
    expect(marker(poi).hint).toBe('Aggressive · In pursuit');
    awareness.maneuver = { type: 'pursue', task: 'searchArea', targetId: 'hiddenNpc', until: 1000 };
    expect(marker(poi).hint).toBe('Aggressive · Searching the area');
    awareness.maneuver = { type: 'flee', task: 'evade' };
    expect(marker(poi).hint).toBe('Aggressive · Fleeing');
    awareness.maneuver = { type: 'flee', task: 'withdraw', until: 1000, waypoint: { x: 1, y: 2 } };
    expect(marker(poi).hint).toBe('Aggressive · Withdrawing');
  });

  it.each(['hidden', 'unknown'] as const)(
    'keeps %s group behavior and identity undisclosed for every reaction',
    (discoveryState) => {
      for (const reaction of ['aggressive', 'neutral', 'cowardly'] as const) {
        const poi = { ...patrol(reaction), discoveryState };
        if (discoveryState === 'hidden') expect(marker(poi)).toBeUndefined();
        else
          expect(marker(poi)).toEqual({ id: 'patrol', templateId: poi.templateId, discoveryState });
        expect(resolveRegionPoiName(poi.templateId, discoveryState)).toBe(
          discoveryState === 'unknown' ? 'Unidentified party' : 'Unidentified location',
        );
      }
    },
  );

  it('does not add group information to a static location', () => {
    const hub: RegionPoi = {
      templateId: 'fixtureHub',
      position,
      discoveryState: 'revealed',
      discoveryDifficulty: 0,
      lifetimeDaysLeft: null,
    };
    expect(
      regionPoiPresentation({ cellId: '0-0', pois: { hub }, activeBattles: [], currentTime: 0 })
        .medallions,
    ).toEqual([{ id: 'hub', templateId: 'fixtureHub', discoveryState: 'revealed' }]);
  });
});
