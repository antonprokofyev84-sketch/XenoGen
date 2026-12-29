/**
 * Определяет занятие каждого NPC на текущий период суток во всём мире. Расписание
 * говорит, когда NPC работает, а рабочие места POI — где именно. Резервируем место
 * даже в ещё не посещённом здании, чтобы занятого NPC не встретили в другом месте.
 */
import type { TimeOfDayId } from '@/constants';
import { isPoiOpenAt } from '@/systems/world/poiSchedule';
import type { NpcId } from '@/types/ids.types';
import type { NpcDefinitionMap } from '@/types/npcContent.types';
import type { RuntimeNpcMap } from '@/types/npcRuntime.types';
import type { NpcPlacement, ResolvedNpcSchedule } from '@/types/occupancy.types';
import type {
  NpcSlotDefinition,
  PoiTemplateMap,
  RuntimeSlotAssignments,
} from '@/types/poiContent.types';
import type { WorldNodesById } from '@/types/worldNode.types';
import { isNonCellNode } from '@/types/worldNode.types';

/**
 * Для расчёта нужны расписания, открытые места, их возможные работники
 * и персональные назначения игрока.
 */
export interface NpcScheduleInput {
  /** Кто существует в мире. */
  npcsById: RuntimeNpcMap;

  /** Неизменные авторские данные, включая `baseSchedule`. */
  npcContent: NpcDefinitionMap;

  nodesById: WorldNodesById;
  templates: PoiTemplateMap;
  assignments: RuntimeSlotAssignments;
  timeOfDay: TimeOfDayId;
}

/**
 * Проверяет, может ли место принять работника сейчас. Закрытые и удаляемые места
 * освобождают работников. Обнаружил ли игрок здание, на расписание не влияет.
 */
function* openWorkSlots(input: NpcScheduleInput) {
  for (const node of Object.values(input.nodesById)) {
    if (!isNonCellNode(node) || node.pendingRemoval) continue;
    if (!isPoiOpenAt(node, input.timeOfDay)) continue;

    for (const slot of input.templates[node.templateId]?.npcSlots?.work ?? []) {
      yield { placement: { poiId: node.id, slotId: slot.id }, slot };
    }
  }
}

/**
 * Резервирует рабочее место за NPC.
 *
 * Первая удачная резервация закрепляется: повторные кандидатуры того же NPC
 * игнорируются, поэтому порядок проходов и задаёт приоритет источников.
 */
function reserveWorkplace(
  reservations: Partial<Record<NpcId, NpcPlacement>>,
  input: NpcScheduleInput,
  npcId: NpcId,
  placement: NpcPlacement,
): void {
  if (reservations[npcId] !== undefined) return;
  if (!(npcId in input.npcsById)) return;
  if (input.npcContent[npcId]?.baseSchedule[input.timeOfDay] !== 'work') return;

  // Несколько кандидатов одного слота получают независимые записи расписания.
  reservations[npcId] = { ...placement };
}

/**
 * Сопоставляет работающих NPC с конкретными work slots.
 *
 * Назначения игрока имеют приоритет над авторским членством, поэтому
 * назначения разбираются первым проходом. Slot с назначением работает по
 * принципу «либо назначенный NPC, либо никто», и его авторские кандидаты во
 * втором проходе не рассматриваются.
 *
 * Несколько кандидатов одного slot резервируются одновременно: slot займёт
 * один из них, остальные останутся неразмещёнными.
 */
function collectWorkplaceReservations(
  input: NpcScheduleInput,
): Partial<Record<NpcId, NpcPlacement>> {
  const reservations: Partial<Record<NpcId, NpcPlacement>> = {};
  const unassigned: { placement: NpcPlacement; slot: NpcSlotDefinition }[] = [];
  for (const workplace of openWorkSlots(input)) {
    const { placement } = workplace;
    const assigned = input.assignments[placement.poiId]?.[placement.slotId];
    if (assigned === undefined) unassigned.push(workplace);
    else reserveWorkplace(reservations, input, assigned, placement);
  }
  for (const { placement, slot } of unassigned) {
    for (const npcId of slot.candidateNpcIds)
      reserveWorkplace(reservations, input, npcId, placement);
  }

  return reservations;
}

/**
 * Возвращает расписания с привязкой к рабочим местам. Если рабочее время наступило,
 * а места нет, NPC получает состояние unplaced. Кто именно будет показан в каждом
 * помещении, решается при заполнении этого помещения.
 */
export function resolveNpcSchedules(input: NpcScheduleInput): Record<NpcId, ResolvedNpcSchedule> {
  const reservations = collectWorkplaceReservations(input);
  const schedules: Record<NpcId, ResolvedNpcSchedule> = {};

  for (const npcId of Object.keys(input.npcsById)) {
    const baseState = input.npcContent[npcId]?.baseSchedule[input.timeOfDay];
    if (baseState === undefined) continue;

    if (baseState !== 'work') {
      schedules[npcId] = { state: baseState };
      continue;
    }

    const workplace = reservations[npcId];
    schedules[npcId] = workplace ? { state: 'work', workplace } : { state: 'unplaced' };
  }

  return schedules;
}
