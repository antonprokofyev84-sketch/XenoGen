/**
 * Управляет временем и командами игрока на открытой карте региона. RegionMap.tsx
 * создаёт один контроллер на время показа экрана. Контроллер работает с копией
 * данных мира из systems/region/snapshot.ts, поэтому движение не требует записи
 * в основной стор на каждом кадре.
 *
 * Путь от кадра до события начинается в advance. Игровые правила исполняют
 * playerCommands и stepRegion, а sync через regionWorld.ts передаёт изменения в мир
 * при смене периода суток, перехвате, подтверждении входа или уходе с карты.
 */
import { shallow } from 'zustand/shallow';
import { createStore } from 'zustand/vanilla';

import type { REGION_CAMP_REST_MINUTES } from '@/data/region.rules';
import {
  GAME_MINUTES_PER_REAL_SECOND,
  REGION_CAMP_TIME_SPEED,
  REGION_STEP_GAME_MINUTES,
  REGION_TIME_SPEEDS,
} from '@/data/region.rules';
import { groupCourse } from '@/systems/region/groupMovement';
import { regionPoiPresentation } from '@/systems/region/groupPresentation';
import {
  isCamp,
  isResting,
  selectDestination,
  setCamp,
  startCampRest,
} from '@/systems/region/playerCommands';
import { nextTimeBoundary } from '@/systems/region/regionTime';
import { scoutRadii } from '@/systems/region/scouting';
import { stepRegion } from '@/systems/region/stepRegion';
import type { PoiEntryBlockReason } from '@/systems/world/poiEntry';
import type { RegionActorProfile } from '@/types/groupReaction.types';
import type {
  RegionCamp,
  RegionDestinationScreen,
  RegionMovementTarget,
  RegionPauseReason,
  RegionPoint,
  RegionSimulation,
  RegionTravelMode,
  RegionWorldCommand,
} from '@/types/region.types';

export type RegionTimeSpeed = (typeof REGION_TIME_SPEEDS)[number];

/**
 * Данные для React. Здесь нужны минуты на часах, состав видимых фишек и команды,
 * которые можно предложить игроку после остановки.
 */
export interface RegionHudState extends ReturnType<typeof regionPoiPresentation> {
  travelMode: RegionTravelMode;
  currentTime: number;
  paused: boolean;
  speed: RegionTimeSpeed;
  target: RegionMovementTarget | null;
  arrivedPoiId: string | null;
  entryBlock?: PoiEntryBlockReason;
  targetLost: boolean;
  camp: RegionCamp | null;
  stamina: { id: string; name: string; value: number; max: number; tired: boolean }[];
  scoutRadius: number;
}

/** Координаты для одного кадра. regionRenderer.ts перемещает уже созданные элементы. */
export interface RegionRenderFrame {
  partyPosition: RegionPoint;
  target: RegionMovementTarget | null;
  poiPositions: Record<string, RegionPoint & { velocity?: RegionPoint }>;
}

type SynchronizeRegion = (
  simulation: RegionSimulation,
  command?: RegionWorldCommand,
) => { simulation: RegionSimulation; pause?: boolean } | null;

function stableRows<T>(previous: T[], next: T[]) {
  if (previous.length !== next.length) return next;
  return next.every((row, i) => shallow(row, previous[i])) ? previous : next;
}

/** Хранит точное состояние игры отдельно от промежуточных координат для отрисовки. */
export class RegionController {
  readonly hud;
  private paused = true;
  private speed: RegionTimeSpeed = 1;
  private accumulator = 0;
  private previous: Pick<RegionRenderFrame, 'partyPosition' | 'poiPositions'>;
  private stopReason: RegionPauseReason | null = null;
  private boundary: number;
  private frameId = 0;
  private previousTimestamp: number | null = null;
  private simulation: RegionSimulation;
  private readonly synchronize: SynchronizeRegion;

  constructor(simulation: RegionSimulation, synchronize: SynchronizeRegion) {
    this.simulation = simulation;
    this.synchronize = synchronize;
    this.previous = this.positions();
    this.boundary = nextTimeBoundary(simulation.currentTime);
    this.hud = createStore<RegionHudState>(() => this.hudState());
  }

  getSimulation(): Readonly<RegionSimulation> {
    return this.simulation;
  }

  /**
   * Рисуем и тот кадр, в котором произошла автопауза. Пока часы стоят, обновление
   * фишек и изменение размера карты обрабатывает layout effect в RegionMap.
   */
  start(render: (frame: RegionRenderFrame) => void): void {
    this.previousTimestamp = null;
    const frame = (timestamp: number) => {
      if (!this.paused) {
        this.advanceTo(timestamp);
        render(this.getRenderFrame());
      }
      this.frameId = requestAnimationFrame(frame);
    };
    render(this.getRenderFrame());
    this.frameId = requestAnimationFrame(frame);
  }

  /** Останавливает кадры при закрытии экрана. Навигация уже сохранила состояние карты. */
  stop(): void {
    cancelAnimationFrame(this.frameId);
    this.previousTimestamp = null;
  }

  moveToPoint(point: RegionPoint, timestamp?: number): void {
    // Проверяем координаты из события ввода до изменения маршрута.
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    this.move({ type: 'point', position: point }, timestamp);
  }

  moveToPoi(poiId: string, timestamp?: number): void {
    this.move({ type: 'poi', poiId }, timestamp);
  }

  private move(target: RegionMovementTarget, timestamp?: number): void {
    if (isCamp(this.simulation.partyActivity) || !this.advanceBeforeCommand(timestamp)) return;
    const result = selectDestination(this.simulation, target);
    if (result === 'unavailable') {
      // Прежний маршрут сохраняется, но за неполный шаг мог измениться состав фишек.
      this.publishHud();
    } else if (this.movementTarget) {
      this.resume(timestamp);
    } else {
      this.stopReason = result;
      this.stopAndPublish();
    }
  }

  togglePause(timestamp?: number): void {
    if (this.paused) this.resume(timestamp);
    else this.pause(timestamp);
  }

  private advanceTo(timestamp: number): void {
    const previous = this.previousTimestamp;
    // RAF может иметь метку начала кадра раньше события ввода того же кадра.
    if (previous !== null && timestamp <= previous) return;
    this.previousTimestamp = timestamp;
    if (previous !== null) this.advance((timestamp - previous) / 1000);
  }

  /**
   * Завершает прежнюю команду точно в момент нового ввода, включая неполный шаг.
   * Возвращает false, если за это время произошёл перехват или сработала автопауза.
   * В этом случае обрабатываем событие, а команду из уже устаревшего кадра пропускаем.
   */
  private advanceBeforeCommand(timestamp?: number): boolean {
    if (timestamp === undefined || this.paused) return true;
    this.advanceTo(timestamp);
    if (this.paused) return false;
    // После сброса накопителя интерполяция начнётся с нуля. Сохраняем видимые
    // позиции до расчёта остатка, иначе все фишки перескочат на шаг вперёд.
    this.previous = this.interpolatedPositions();
    const pending = this.accumulator;
    this.accumulator = 0;
    this.advanceInterval(pending);
    if (this.paused) this.publishHud();
    return !this.paused;
  }

  private resume(timestamp?: number): void {
    if (this.paused) this.previousTimestamp = timestamp ?? null;
    this.stopReason = null;
    this.paused = false;
    this.publishHud();
  }

  setSpeed(speed: RegionTimeSpeed, timestamp?: number): void {
    if (timestamp !== undefined && !this.paused) {
      this.advanceTo(timestamp);
      // В интервале до команды мог произойти контакт или автопауза.
      if (this.paused) return;
    }
    this.speed = speed;
    this.resume(timestamp);
  }

  pause(timestamp?: number): void {
    if (this.paused || !this.advanceBeforeCommand(timestamp)) return;
    this.stopAndPublish();
  }

  navigate(screen: RegionDestinationScreen, timestamp?: number): void {
    if (!this.advanceBeforeCommand(timestamp)) return;
    this.sync({ type: 'screen', screen });
  }

  updatePlayerProfile(apply: () => RegionActorProfile, timestamp?: number): void {
    if (!this.advanceBeforeCommand(timestamp)) return;
    this.freeze();
    this.simulation.playerProfile = apply();
    this.publishHud();
  }

  setTravelMode(mode: RegionTravelMode, timestamp?: number): void {
    if (!this.advanceBeforeCommand(timestamp)) return;
    this.simulation.travelMode = mode;
    this.publishHud();
  }

  confirmEntry(): void {
    // Предложение существует только после контакта с прямым обнаруженным POI карты.
    const id = this.arrivedPoiId;
    if (id === null || this.simulation.pois[id].entryBlock) return;
    this.sync({ type: 'enterPoi', poiId: id });
    this.publishHud();
  }

  declineEntry(): void {
    this.stopReason = null;
    this.publishHud();
  }

  makeCamp(timestamp?: number): void {
    if (!this.advanceBeforeCommand(timestamp)) return;
    setCamp(this.simulation, 'idle');
    this.stopReason = null;
    this.stopAndPublish();
  }

  rest(minutes: (typeof REGION_CAMP_REST_MINUTES)[number], timestamp?: number): void {
    this.startRest(minutes, timestamp);
  }

  sleep(timestamp?: number): void {
    this.startRest('sleep', timestamp);
  }

  private startRest(duration: number | 'sleep', timestamp?: number): void {
    if (this.simulation.partyActivity?.type !== 'idle' || !this.advanceBeforeCommand(timestamp))
      return;
    startCampRest(this.simulation, duration);
    this.accumulator = 0;
    this.previous = this.positions();
    this.resume(timestamp);
  }

  stopRest(timestamp?: number): void {
    if (isResting(this.simulation.partyActivity)) this.makeCamp(timestamp);
  }

  packCamp(timestamp?: number): void {
    if (!isCamp(this.simulation.partyActivity) || !this.advanceBeforeCommand(timestamp)) return;
    setCamp(this.simulation, null);
    this.stopAndPublish();
  }

  /**
   * Переводит реальные секунды в игровые минуты с учётом скорости и сна в лагере.
   * Выполняет только полные шаги фиксированной длины. Остаток переходит в следующий
   * кадр, поэтому частота отрисовки не задаёт частоту бросков разведки или боя.
   */
  advance(realSeconds: number): void {
    if (this.paused) return;
    const speed = isResting(this.simulation.partyActivity) ? REGION_CAMP_TIME_SPEED : this.speed;
    this.accumulator += realSeconds * GAME_MINUTES_PER_REAL_SECOND * speed;
    // Допуск не даёт потерять шаг на границе из-за суммы дробных кадровых интервалов.
    const steps = Math.floor((this.accumulator + 1e-9) / REGION_STEP_GAME_MINUTES);
    for (let i = 0; i < steps && !this.paused; i++) {
      this.accumulator = Math.max(0, this.accumulator - REGION_STEP_GAME_MINUTES);
      this.previous = this.positions();
      this.advanceInterval(REGION_STEP_GAME_MINUTES);
    }
    if (steps > 0) this.publishHud();
  }

  /**
   * Один шаг может вместить несколько событий. Например, патруль дошёл до точки
   * на середине шага. После выбора нового курса доигрываем оставшееся время.
   * При остановке игрока или перехвате оставшаяся часть шага может уже не понадобиться.
   */
  private advanceInterval(remaining: number): void {
    while (remaining > 1e-9 && !this.paused) {
      const { minutes, pauseReason, interception } = stepRegion(this.simulation, remaining, {
        boundary: this.boundary,
      });
      remaining -= minutes;
      if (pauseReason) {
        this.stopReason = pauseReason;
        this.stopAtCurrentPosition();
      }
      if (interception) this.sync(interception);
      else if (this.simulation.currentTime === this.boundary) this.sync();
    }
  }

  getRenderFrame(): RegionRenderFrame {
    return {
      ...this.interpolatedPositions(),
      target: this.movementTarget,
    };
  }

  /**
   * Для плавного движения рисуем положение между двумя рассчитанными точками.
   * Контакты и разведка используют точные координаты из simulation.
   */
  private interpolatedPositions() {
    const fraction = this.accumulator / REGION_STEP_GAME_MINUTES;
    const interpolate = (from: RegionPoint, to: RegionPoint) => ({
      x: from.x + (to.x - from.x) * fraction,
      y: from.y + (to.y - from.y) * fraction,
    });
    return {
      partyPosition: interpolate(this.previous.partyPosition, this.simulation.partyPosition),
      poiPositions: Object.fromEntries(
        Object.entries(this.simulation.pois).map(([id, poi]) => [
          id,
          {
            ...interpolate(this.previous.poiPositions[id] ?? poi.position, poi.position),
            // Стрелкам нужен курс. Координаты скрытой цели остаются в симуляции.
            velocity:
              poi.discoveryState === 'revealed' && poi.group
                ? groupCourse(poi, this.simulation).velocity
                : undefined,
          },
        ]),
      ),
    };
  }

  private positions() {
    return {
      partyPosition: this.simulation.partyPosition,
      poiPositions: Object.fromEntries(
        Object.entries(this.simulation.pois).map(([id, poi]) => [id, poi.position]),
      ),
    };
  }

  private stopAndPublish(): void {
    this.freeze();
    this.publishHud();
  }

  private freeze(): void {
    this.paused = true;
    this.previousTimestamp = null;
  }

  private stopAtCurrentPosition(): void {
    this.freeze();
    this.accumulator = 0;
    this.previous = this.positions();
  }

  private get movementTarget() {
    const { partyActivity } = this.simulation;
    return isCamp(partyActivity) ? null : partyActivity;
  }

  private get arrivedPoiId() {
    if (this.stopReason?.type !== 'arrived') return null;
    const { target } = this.stopReason;
    return target.type === 'poi' ? target.poiId : null;
  }

  /**
   * Передаёт миру копию карты вместе с причиной синхронизации. Если игрок остался
   * на карте, принимаем обновлённые данные мира и проверяем, существует ли ещё цель.
   * Например, у места битвы в полночь мог истечь срок жизни.
   */
  private sync(command?: RegionWorldCommand): void {
    const target = this.movementTarget;
    const arrived = this.arrivedPoiId;
    const next = this.synchronize(this.simulation, command);
    if (next === null) {
      this.stopReason = null;
      this.stopAtCurrentPosition();
      return;
    }
    this.simulation = next.simulation;
    if (next.pause) this.stopAtCurrentPosition();
    this.boundary = nextTimeBoundary(this.simulation.currentTime);
    // Мир уже снял устаревший маршрут. После прибытия мог исчезнуть сам адресат предложения.
    if (
      (target?.type === 'poi' && this.movementTarget === null) ||
      (arrived !== null && !this.simulation.pois[arrived])
    ) {
      this.stopReason = { type: 'targetLost' };
      this.stopAtCurrentPosition();
    }
  }

  private hudState(): RegionHudState {
    const arrivedPoiId = this.arrivedPoiId;
    return {
      travelMode: this.simulation.travelMode,
      currentTime: Math.floor(this.simulation.currentTime / 60_000) * 60_000,
      paused: this.paused,
      speed: this.speed,
      target: this.movementTarget,
      arrivedPoiId,
      entryBlock: arrivedPoiId === null ? undefined : this.simulation.pois[arrivedPoiId].entryBlock,
      targetLost: this.stopReason?.type === 'targetLost',
      camp: isCamp(this.simulation.partyActivity) ? this.simulation.partyActivity : null,
      scoutRadius: scoutRadii(this.simulation.scout.perception).outerRadius,
      ...regionPoiPresentation(this.simulation),
      stamina: this.simulation.members.map((member) => ({
        id: member.id,
        name: member.name,
        max: member.maxStamina,
        value: Math.round(member.stamina * 10) / 10,
        tired: member.stamina <= 0,
      })),
    };
  }

  /**
   * Сохраняет ссылки на неизменившиеся списки. React обновит панели, когда поменяются
   * их данные, а для одного лишь перемещения фишек хватит renderRegionFrame.
   */
  private publishHud(): void {
    const next = this.hudState();
    const previous = this.hud.getState();
    if (shallow(previous.camp, next.camp)) next.camp = previous.camp;
    if (shallow(previous.target, next.target)) next.target = previous.target;
    next.stamina = stableRows(previous.stamina, next.stamina);
    next.medallions = stableRows(previous.medallions, next.medallions);
    next.battles = stableRows(previous.battles, next.battles);
    next.battleEffects = stableRows(previous.battleEffects, next.battleEffects);
    next.poiEffects = stableRows(previous.poiEffects, next.poiEffects);
    if (!shallow(previous, next)) this.hud.setState(next);
  }
}
