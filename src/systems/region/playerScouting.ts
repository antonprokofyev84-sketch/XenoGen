/** Игрок запоминает результат разведки каждого места и боя на карте. */
import {
  PLAYER_SCOUT_UNKNOWN_THRESHOLD,
  REGION_BATTLE_RULES,
  REGION_SCOUT_AUTO_PAUSE,
} from '@/data/region.rules';
import { characterSelectors } from '@/state/gameSlices/characters';
import type { StoreState } from '@/state/useGameState';
import { availableRegionPois } from '@/systems/region/groupBattle';
import { regionDistance } from '@/systems/region/movement';
import { rollDetection } from '@/systems/region/scouting';
import type {
  PoiDiscoveryState,
  RegionPoint,
  RegionSimulation,
  ScoutProfile,
} from '@/types/region.types';

/** Оба параметра разведки партии принадлежат главному герою. */
export function resolvePlayerScoutProfile(state: StoreState): ScoutProfile {
  const { protagonistId } = state.characters;
  const { per } = characterSelectors.selectEffectiveMainStats(protagonistId)(state);
  const { scouting } = characterSelectors.selectEffectiveSkills(protagonistId)(state);
  // Тяжёлая травма вместе с опьянением может снизить восприятие ниже нуля.
  return { perception: Math.max(0, per), scouting };
}

/**
 * Частичный успех показывает знак вопроса, полный раскрывает цель. Неудачный бросок
 * сохраняет всё, что игрок узнал раньше.
 */
export function resolveScoutDiscovery(
  current: Exclude<PoiDiscoveryState, 'revealed'>,
  roll: number,
  difficulty: number,
): PoiDiscoveryState {
  if (roll >= difficulty) return 'revealed';
  if (roll >= difficulty * PLAYER_SCOUT_UNKNOWN_THRESHOLD) return 'unknown';
  return current;
}

/** Проводит очередную разведку и возвращает, нужна ли автопауза из-за открытия группы. */
export function scoutRegionPois(
  simulation: Pick<RegionSimulation, 'pois' | 'scout' | 'partyPosition' | 'activeBattles'>,
  autoPause = REGION_SCOUT_AUTO_PAUSE,
) {
  const discover = (
    target: { position: RegionPoint; discoveryState: PoiDiscoveryState },
    difficulty: number,
  ) => {
    if (target.discoveryState === 'revealed') return;
    const distance = regionDistance(simulation.partyPosition, target.position);
    const roll = rollDetection(simulation.scout, distance);
    if (roll !== undefined)
      target.discoveryState = resolveScoutDiscovery(target.discoveryState, roll, difficulty);
  };
  let pause = false;
  const available = availableRegionPois(simulation.pois, simulation.activeBattles);
  for (const id of Object.keys(available).sort()) {
    const poi = available[id];
    const previous = poi.discoveryState;
    discover(poi, poi.discoveryDifficulty);
    if (poi.group && previous !== poi.discoveryState) {
      pause ||= previous === 'hidden' ? autoPause.firstDetection : autoPause.identification;
    }
  }
  // Бои уже упорядочены по ID. Проверка центра не меняет разведку участников.
  for (const battle of simulation.activeBattles)
    discover(battle, REGION_BATTLE_RULES.discoveryDifficulty);
  return pause;
}
