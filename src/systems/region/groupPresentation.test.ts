import { describe, expect, it } from 'vitest';

import { INITIAL_CELLS } from '@/data/initial/cells';
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { resolveGroupPresentation } from '@/systems/region/groupPresentation';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { createCellNode, createPoiNode } from '@/systems/world/initialWorldFactory';
import { resolveRegionPoiName } from '@/systems/world/locationPresentation';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { GroupReaction } from '@/types/groupReaction.types';

function patrol(reaction: GroupReaction | null) {
  const poi = createPoiNode(
    {
      id: 'patrol',
      templateId: 'fixturePatrol',
      parentId: '0-0',
      details: { discoveryState: 'revealed' },
    },
    createCellNode(INITIAL_CELLS[0]),
    POI_TEMPLATES.fixturePatrol,
  );
  // createPoiNode нормализует awareness для template патруля с detection.
  poi.group!.awareness.observations =
    reaction === null
      ? {}
      : {
          [PLAYER_REGION_ACTOR_ID]: {
            priorityScore: 0,
            until: 1000,
            ...scriptedDecision(reaction),
            lastSeenAt: 0,
            lastKnownComposition: { headcount: 1, fighterPower: 1 },
            lastKnownPosition: { x: 0, y: 0 },
          },
        };
  return poi;
}
describe('Group medallion information', () => {
  it('distinguishes avoiding the player, active flight and waiting for a battle', () => {
    const poi = patrol('neutral');
    // patrol() создаёт раскрытую группу с памятью игрока.
    const { awareness } = poi.group!;
    const player = awareness.observations.$player;
    const show = () => resolveGroupPresentation('revealed', poi.group);
    player.action = 'avoid';
    expect(show()).toMatchObject({ state: 'cowardly', hint: 'Avoiding you · Patrolling' });
    Object.assign(player, {
      action: 'neutral',
      chaseResponse: 'flee',
      threat: 'proximity',
    });
    awareness.maneuver = { type: 'flee', task: 'evade' };
    expect(show()).toMatchObject({ state: 'cowardly', hint: 'Frightened · Fleeing' });
    delete player.threat;
    awareness.maneuver = {
      type: 'waitForBattle',
      targetId: 'hunter',
    };
    expect(show()).toMatchObject({ state: 'alerted', activity: 'Waiting for the battle to end' });
    expect(resolveGroupPresentation('hidden', poi.group)).toBeNull();
  });

  it('does not turn NPC-only awareness into an alert about the player', () => {
    const poi = patrol('aggressive');
    // createPoiNode создал awareness патруля; переносим ту же память на другого NPC.
    const awareness = poi.group!.awareness;
    awareness.observations.caravan = awareness.observations[PLAYER_REGION_ACTOR_ID];
    delete awareness.observations[PLAYER_REGION_ACTOR_ID];
    expect(resolveGroupPresentation(poi.details.discoveryState, poi.group)).toEqual({
      state: 'ordinary',
      hint: 'Patrolling',
      activity: 'Patrolling',
    });
  });
  it.each([
    [null, 'ordinary', 'Patrolling'],
    ['neutral', 'alerted', 'Alerted'],
    ['aggressive', 'aggressive', 'Aggressive'],
    ['cowardly', 'cowardly', 'Frightened'],
  ] as const)('shows state %s for a revealed group', (reaction, state, hint) => {
    const poi = patrol(reaction);
    expect(resolveGroupPresentation(poi.details.discoveryState, poi.group)).toEqual({
      state,
      activity: 'Patrolling',
      hint: reaction ? hint + ' · Patrolling' : hint,
    });
  });
  it('distinguishes pursuit of the player from other activity without exposing an NPC identity', () => {
    const poi = patrol('aggressive');
    // patrol() создаёт раскрытую группу с активной памятью об игроке.
    const awareness = poi.group!.awareness;
    awareness.maneuver = {
      type: 'pursue',
      task: 'moveToLastKnown',
      targetId: PLAYER_REGION_ACTOR_ID,
    };
    expect(resolveGroupPresentation(poi.details.discoveryState, poi.group)?.hint).toBe(
      'Aggressive · Pursuing you',
    );
    awareness.maneuver.targetId = 'hiddenNpc';
    expect(resolveGroupPresentation(poi.details.discoveryState, poi.group)?.hint).toBe(
      'Aggressive · In pursuit',
    );
    awareness.maneuver = { type: 'pursue', task: 'searchArea', targetId: 'hiddenNpc', until: 1000 };
    expect(resolveGroupPresentation(poi.details.discoveryState, poi.group)?.hint).toBe(
      'Aggressive · Searching the area',
    );
    awareness.maneuver = { type: 'flee', task: 'evade' };
    expect(resolveGroupPresentation(poi.details.discoveryState, poi.group)?.hint).toBe(
      'Aggressive · Fleeing',
    );
    awareness.maneuver = { type: 'flee', task: 'withdraw', until: 1000, waypoint: { x: 1, y: 2 } };
    expect(resolveGroupPresentation(poi.details.discoveryState, poi.group)?.hint).toBe(
      'Aggressive · Withdrawing',
    );
  });
  it.each(['hidden', 'unknown'] as const)(
    'keeps %s group behavior and identity undisclosed for every reaction',
    (discoveryState) => {
      for (const reaction of ['aggressive', 'neutral', 'cowardly'] as const) {
        const poi = patrol(reaction);
        poi.details.discoveryState = discoveryState;
        expect(resolveGroupPresentation(poi.details.discoveryState, poi.group)).toBeNull();
        expect(resolveRegionPoiName(poi.templateId, poi.details.discoveryState)).toBe(
          discoveryState === 'unknown' ? 'Unidentified party' : 'Unidentified location',
        );
      }
    },
  );
  it('does not add group state to a static location', () => {
    const poi = createPoiNode(
      {
        id: 'hub',
        templateId: 'fixtureHub',
        parentId: '0-0',
        details: { discoveryState: 'revealed' },
      },
      createCellNode(INITIAL_CELLS[0]),
      POI_TEMPLATES.fixtureHub,
    );
    expect(resolveGroupPresentation(poi.details.discoveryState, poi.group)).toBeNull();
  });
});
