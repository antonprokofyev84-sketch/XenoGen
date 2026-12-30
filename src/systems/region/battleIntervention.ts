/** Выбор стороны чужого боя и вероятность приказа. Броски выполняет battleVolunteers. */
import { ALLY_THRESHOLD, ENEMY_THRESHOLD } from '@/data/factions.rules';
import { FACTION_RELATIONS } from '@/data/initial/factionRelations';
import { encounterChances, helpChance } from '@/systems/region/groupReaction';
import { winChance } from '@/systems/region/winChance';
import type { GroupComposition, GroupIntent, ReactionWindows } from '@/types/groupReaction.types';
import type { FactionId, PoiId } from '@/types/ids.types';
import type { VolunteerOrder } from '@/types/region.types';

type BattleSide = readonly { id: PoiId; faction: FactionId }[];

export interface BattleMember {
  id: PoiId;
  side: 0 | 1;
  relation: number;
}

/** Фракция (для наёмника — наниматель) задаёт отношение, а намерение относится к отряду. */
export function battleRelations(observer: FactionId, sides: readonly [BattleSide, BattleSide]) {
  const members: BattleMember[] = [];
  for (const side of [0, 1] as const) {
    for (const { id, faction } of sides[side])
      members.push({ id, side, relation: FACTION_RELATIONS[observer][faction] });
  }
  return members.sort((a, b) => (a.id < b.id ? -1 : 1));
}

interface BattleMotives {
  side: 0 | 1;
  reason: 'attack' | 'help' | 'both';
  confirm?: BattleMember;
}

/** Нельзя сражаться на стороне врага или против союзника. */
export function vetoesSide(relation: number, sameSide: boolean) {
  return sameSide ? relation <= ENEMY_THRESHOLD : relation >= ALLY_THRESHOLD;
}

/** Единственный мотив к нейтральному отряду требует подтверждения при выдаче приказа. */
function memberMotive(member: BattleMember, intent: GroupIntent): BattleMotives | undefined {
  const confirm =
    member.relation > ENEMY_THRESHOLD && member.relation < ALLY_THRESHOLD ? member : undefined;
  switch (intent) {
    case 'neutral':
      return;
    case 'sympathetic':
      return { side: member.side, reason: 'help', confirm };
    case 'hostile':
      return { side: member.side === 0 ? 1 : 0, reason: 'attack', confirm };
  }
}

/** Все намерения уже известны. Запреты действуют и при нейтральном результате броска. */
export function battleMotives(
  members: readonly BattleMember[],
  intents: VolunteerOrder['intents'],
): BattleMotives | undefined {
  let motives: BattleMotives | undefined;
  for (const member of members) {
    const next = memberMotive(member, intents[member.id]);
    if (!next) continue;
    if (!motives) {
      motives = next;
      continue;
    }
    if (motives.side !== next.side) return;
    // Второй согласованный мотив снимает необходимость подтверждения первого.
    motives.confirm = undefined;
    if (motives.reason !== next.reason) motives.reason = 'both';
  }
  if (!motives) return;
  const { side } = motives;
  if (members.some((member) => vetoesSide(member.relation, member.side === side))) return;
  return motives;
}

/** Состав обеих сторон взят в один момент. Отряды одной фракции сохраняют свою силу. */
export function interventionChance(
  groupReactionRules: ReactionWindows,
  motives: BattleMotives,
  sides: readonly [readonly GroupComposition[], readonly GroupComposition[]],
  observer: GroupComposition,
): number {
  const allies = sides[motives.side];
  const opponents = sides[1 - motives.side];
  const withUs = winChance([...allies, observer], opponents);
  const attack = () => encounterChances(groupReactionRules, withUs).attack;
  const help = () => helpChance(groupReactionRules.help, withUs, winChance(allies, opponents));
  switch (motives.reason) {
    case 'attack':
      return attack();
    case 'help':
      return help();
    case 'both':
      return Math.max(attack(), help());
  }
}
