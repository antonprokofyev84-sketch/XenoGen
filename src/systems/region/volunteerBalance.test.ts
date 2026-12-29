import { afterEach, expect, it, vi } from 'vitest';

import { FACTION_DEFINITIONS } from '@/data/initial/factions';
import { SCOUT_INTERVAL_GAME_MINUTES } from '@/data/region.rules';
import * as volunteers from '@/systems/region/battleVolunteers';
import { battleOf } from '@/systems/region/groupBattle';
import { resolveGroupCharacteristics } from '@/systems/region/groupCharacteristics';
import { battleContact, startGroupBattles } from '@/systems/region/groupContacts';
import * as reactions from '@/systems/region/groupReaction';
import { planGroupStep } from '@/systems/region/groupStep';
import { scoutRadii } from '@/systems/region/scouting';
import { createTestGroup, testRegionSnapshot } from '@/systems/region/testGroup';
import * as rng from '@/systems/rolls/rng';
import type { ReactionWindows } from '@/types/groupReaction.types';
import type { RegionBattle, RegionPoi, RegionPoiSnapshot } from '@/types/region.types';

const extended = process.env.REGION_ACCEPTANCE === '1';
const runs = extended ? 30_000 : 100;
const profiles: Record<string, ReactionWindows> = {
  // Валидатор требует правила реакции для каждой фракции, доступной при найме охраны.
  mercenarys: FACTION_DEFINITIONS.mercenarys.groupReactionRules!,
  militia: {
    attack: { max: 15, from: 50 },
    avoid: { max: 70, to: 10 },
    help: { max: 100, from: 35, to: 50, slope: 2.5 },
  },
};
const stats = resolveGroupCharacteristics('patrol', {
  threat: 0,
  techLevel: 0,
  prosperity: 0,
  contamination: 0,
});
const scout = { perception: stats.perception, scouting: stats.scouting };
const { outerRadius } = scoutRadii(scout.perception);

function squad(faction: string, headcount: number) {
  return {
    ...createTestGroup({ faction, headcount, baseWalkSpeed: stats.baseWalkSpeed }),
    position: { x: 800, y: 800 },
    discoveryState: 'hidden',
    discoveryDifficulty: 0,
    lifetimeDaysLeft: null,
    templateId: 'fixturePatrol',
  } satisfies RegionPoi;
}

function simulate(enemies: number, groupReactionRules: ReactionWindows) {
  const counts = {
    noticed: 0,
    chosen: 0,
    ordered: 0,
    refusedOrder: 0,
    intercepted: 0,
    late: 0,
    arrived: 0,
    rechecked: 0,
    immediate: 0,
    passed: 0,
    refusedEntry: 0,
    joined: 0,
    joinedByFirstVolley: 0,
    defenseWins: 0,
    battleMinutes: 0,
  };
  // Изолированный сценарий с заранее заданной симпатией, без мотива ударить.
  // Все последующие решения, передвижение и залпы выполняет обычный шаг региона.
  const intent = vi
    .spyOn(reactions, 'rollIntent')
    .mockImplementation((relation) => (relation === 100 ? 'sympathetic' : 'neutral'));
  const chance = vi.spyOn(rng, 'rollChance');
  const check = volunteers.acceptsBattle;
  const entry = vi.spyOn(volunteers, 'acceptsBattle').mockImplementation((...args) => {
    counts.arrived++;
    const prior = chance.mock.calls.length;
    const accepted = check(...args);
    if (chance.mock.calls.length > prior) {
      counts.rechecked++;
      if (accepted) counts.passed++;
      else counts.refusedEntry++;
    } else if (accepted) counts.immediate++;
    return accepted;
  });
  function nextEvent(sim: RegionPoiSnapshot) {
    const step = planGroupStep(sim);
    step.finish(step.minutes);
    sim.currentTime += step.minutes * 60_000;
  }

  function followOrder(sim: RegionPoiSnapshot, battle: RegionBattle) {
    while (sim.activeBattles.includes(battle)) {
      // При совпадении сроков подкрепление присоединяется до залпа этого шага.
      const beforeFirstVolley = battle.queues === null;
      nextEvent(sim);
      const engaged = battleOf(sim.activeBattles, 'patrol');
      if (engaged && engaged !== battle) {
        counts.intercepted++;
        return;
      }
      if (entry.mock.calls.length) {
        // Патруль мог вступить и погибнуть на том же залпе.
        if (
          battle.sides[1].some((p) => p.poiId === 'patrol') ||
          sim.defeatedPoiIds.includes('patrol')
        ) {
          counts.joined++;
          if (beforeFirstVolley) counts.joinedByFirstVolley++;
        }
        return;
      }
    }
    counts.late++;
  }

  for (let seed = 1; seed <= runs; seed++) {
    vi.clearAllMocks();
    rng.configureGameRng({ mode: 'seeded', seed });
    const patrol = squad('independents', 10);
    patrol.group.scout = scout;
    patrol.group.groupReactionRules = groupReactionRules;
    // Равномерная точка в круге и независимая фаза первого поиска относительно начала боя.
    const distance = Math.sqrt(rng.gameRng()) * outerRadius;
    const angle = rng.gameRng() * Math.PI * 2;
    patrol.position.x += distance * Math.cos(angle);
    patrol.position.y += distance * Math.sin(angle);
    const start = Math.floor(rng.gameRng() * SCOUT_INTERVAL_GAME_MINUTES * 60_000);
    const sim = testRegionSnapshot(
      { a: squad('traders', enemies), b: squad('independents', 10), patrol },
      { width: 1600, height: 1600 },
      start,
    );
    const [battle] = startGroupBattles(
      sim.pois,
      sim.activeBattles,
      [battleContact('a', 'b')],
      start,
    );
    while (sim.activeBattles.includes(battle) && !battle.consideredBy.patrol) nextEvent(sim);
    if (battle.consideredBy.patrol) {
      counts.noticed++;
      // Единственное решение с двумя установленными намерениями — помощь стороне b.
      if (chance.mock.calls.length) counts.chosen++;
      if (patrol.group.awareness.maneuver.type === 'assist') {
        counts.ordered++;
        followOrder(sim, battle);
      } else counts.refusedOrder++;
    }

    // Учитываем и незамеченные бои. Защита побеждает, даже если выжил только патруль.
    while (sim.activeBattles.includes(battle)) nextEvent(sim);
    if (battle.sides[1].length) counts.defenseWins++;
    counts.battleMinutes += (sim.currentTime - start) / 60_000;
  }
  entry.mockRestore();
  chance.mockRestore();
  intent.mockRestore();
  return counts;
}

afterEach(() => {
  vi.restoreAllMocks();
  rng.configureGameRng({ mode: 'random' });
});

it.each([20, 30])(
  'measures reinforcement arrivals and defense wins against %i',
  (enemies) => {
    expect(scout).toEqual({ perception: 45, scouting: 45 });
    expect(outerRadius).toBe(197.5);
    const patrols = Object.entries(profiles).map(([name, groupReactionRules]) => {
      const counts = simulate(enemies, groupReactionRules);
      if (extended)
        console.info({
          enemies,
          name,
          runs,
          ...counts,
          joinedPercentOfNoticed: (100 * counts.joined) / counts.noticed,
          byFirstVolleyPercentOfNoticed: (100 * counts.joinedByFirstVolley) / counts.noticed,
          defenseWinPercent: (100 * counts.defenseWins) / runs,
          meanMinutes: counts.battleMinutes / runs,
        });
      expect(counts.noticed).toBeGreaterThan(0);
      expect(counts.chosen).toBe(counts.noticed);
      expect(counts.ordered + counts.refusedOrder).toBe(counts.noticed);
      expect(counts.arrived + counts.intercepted + counts.late).toBe(counts.ordered);
      expect(counts.intercepted).toBe(0);
      expect(counts.joined).toBe(counts.immediate + counts.passed);
      expect(counts.joinedByFirstVolley).toBeLessThanOrEqual(counts.joined);
      expect(counts.rechecked).toBe(counts.passed + counts.refusedEntry);
      expect(counts.arrived).toBe(counts.joined + counts.refusedEntry);
      return counts;
    });
    expect(patrols[0].noticed).toBe(patrols[1].noticed);
    expect(patrols[0].joined).toBeLessThan(patrols[1].joined);
    expect(patrols[0].defenseWins).toBeLessThan(patrols[1].defenseWins);
  },
  180000,
);
