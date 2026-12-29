/**
 * Подготовка воспроизводимых карт для тестов движения, боёв и производительности.
 * Для обычного сценария подходит startingRegion. В populatedRegion расставляем
 * копии исходных групп плотнее, чтобы встречи происходили чаще.
 */
import { useGameState } from '@/state/useGameState';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { startRegionGame } from '@/systems/world/testRegionEntry';
import type { RegionSimulation } from '@/types/region.types';

/** Перед каждой проверкой сбрасывает стор и начинает новую игру с заданным seed. */
export function startingRegion(seed = 812): RegionSimulation {
  startRegionGame(seed);
  return createRegionSimulation(useGameState.getState());
}

/** Плотная расстановка тех же пяти видов групп для сравнения нагрузки и потерь. */
export function populatedRegion(count: number, peaceful = false): RegionSimulation {
  const simulation = startingRegion();
  const templates = [
    simulation.pois.fixtureCaravan,
    simulation.pois.fixturePatrol,
    simulation.pois.fixtureAggressiveGroup,
    simulation.pois.fixtureCowardlyGroup,
    simulation.pois.fixtureStealthGroup,
  ];
  simulation.pois = { fixtureHub: simulation.pois.fixtureHub };
  simulation.partyPosition = { x: 1500, y: 1500 };
  simulation.members[0].stamina = 20;
  for (let i = 0; i < count; i++) {
    const poi = structuredClone(templates[i % templates.length]);
    poi.position = { x: 100 + (i % 5) * 150, y: 100 + Math.floor(i / 5) * 150 };
    poi.discoveryState = 'revealed';
    // Все пять исходных fixtures мобильны и получают group при bootstrap.
    const group = poi.group!;
    group.awareness = {
      observations: {},
      maneuver: { type: 'ordinary' },
    };
    if (group.longTermGoal.type === 'patrol')
      group.longTermGoal = {
        type: 'patrol',
        anchor: { type: 'point', position: poi.position },
        radius: 220,
      };
    // Покрываем пересечение порога темпа вместе с разведкой и контактами.
    group.stamina = 21;
    if (peaceful) {
      group.groupReactionRules = {};
      if (group.longTermGoal.type === 'stationary') group.longTermGoal = { type: 'wander' };
    }
    simulation.pois[`group-${String(i).padStart(2, '0')}`] = poi;
  }
  return simulation;
}
