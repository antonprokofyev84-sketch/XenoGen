/**
 * Экран региональной карты. Создаёт RegionController и связывает команды игрока
 * с фишками, часами и панелями. Состав видимых объектов приходит через controller.hud.
 * Координаты меняются чаще, поэтому regionRenderer.ts обновляет их на каждом кадре
 * через ссылки на элементы. Подключение клавиатуры и кадрового цикла — в bindRegionMap.ts.
 */
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent, Ref } from 'react';

import { useStore } from 'zustand';

import { GameScene } from '@/components/GameHud/GameScene';
import { GameTooltip } from '@/components/GameHud/GameTooltip';
import { REGION_MAP_DEFINITIONS } from '@/data/initial/regions';
import { ArrivalPanel, CampPanel } from '@/features/RegionMap/RegionActionPanels';
import { useGameState } from '@/state/useGameState';
import { clampRegionPoint } from '@/systems/region/movement';
import { createRegionSimulation } from '@/systems/region/snapshot';
import { t } from '@/systems/text/i18n';
import { resolveCellRegionLevels } from '@/systems/world/regionLevels';
import type { RegionPoint, RegionSize } from '@/types/region.types';
import type { CellNode } from '@/types/worldNode.types';

import type { RegionRenderFrame } from './RegionController';
import { RegionController } from './RegionController';
import { RegionDebugPanel } from './RegionDebugPanel';
import { RegionHud } from './RegionHud';
import { BattleMarker, ExitMarker, PlayerMarker, PoiMarker } from './RegionMarkers';
import { RegionSky } from './RegionSky';
import { bindRegionMap } from './bindRegionMap';
import { createMapTransform, screenToWorld, worldToScreen } from './mapTransform';
import { renderRegionFrame } from './regionRenderer';
import { applyPlayerTestSettings, synchronizeRegion } from './regionWorld';

import './RegionMap.scss';

/** Хранит связь между ID из симуляции и элементом на экране, пока он существует. */
function bindAnchor(anchors: Map<string, HTMLElement>, id: string, element: HTMLElement | null) {
  if (element) anchors.set(id, element);
  else anchors.delete(id);
}

/**
 * Центр боя неподвижен, его дым можно разместить сразу. Для остальных источников
 * положение шлейфа будет обновляться вместе с POI через regionRenderer.ts.
 */
function Smoke({ ref, battleCenter }: { ref?: Ref<HTMLSpanElement>; battleCenter?: RegionPoint }) {
  return (
    <span
      className="regionSmoke"
      ref={ref}
      data-source={battleCenter ? 'battle' : 'poi'}
      style={battleCenter && { left: battleCenter.x, top: battleCenter.y }}
    >
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

export function RegionMap() {
  const cellId = useGameState((state) => state.party.currentPartyPosition);
  // Новая карта открывается на паузе со своим контроллером и снимком.
  return <RegionScene key={cellId} cellId={cellId} />;
}

function RegionScene({ cellId }: { cellId: string }) {
  const cell = useGameState((state) => state.poiSlice.pois[cellId] as CellNode);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const partyRef = useRef<HTMLSpanElement>(null);
  const radiusRef = useRef<HTMLDivElement>(null);
  const destinationRef = useRef<HTMLDivElement>(null);
  const poiRefs = useRef(new Map<string, HTMLElement>());
  const smokeRefs = useRef(new Map<string, HTMLElement>());
  const [viewport, setViewport] = useState<RegionSize>({ width: 1600, height: 900 });
  const [picked, setPicked] = useState<{ point: RegionPoint; copied?: boolean }>();

  // Экран открывают только для клетки с картой в REGION_MAP_DEFINITIONS.
  const definition = REGION_MAP_DEFINITIONS[cellId]!;
  const transform = useMemo(
    () => createMapTransform(definition.size, viewport),
    [definition.size, viewport],
  );
  const transformRef = useRef(transform);
  // При смене размера окна или состава фишек продолжаем ту же симуляцию.
  // Повторная загрузка из стора потеряла бы путь после последней синхронизации.
  const [controller] = useState(
    () => new RegionController(createRegionSimulation(useGameState.getState()), synchronizeRegion),
  );
  const live = useStore(controller.hud);
  const mapBounds = {
    left: transform.offset.x,
    top: transform.offset.y,
    width: definition.size.width * transform.scale,
    height: definition.size.height * transform.scale * transform.verticalScale,
  };
  const radiusX = live.scoutRadius * transform.scale;
  const radiusY = radiusX * transform.verticalScale;
  const { medallions, smokeSources, target, travelMode, paused } = live;
  const inCamp = live.camp !== null;

  const render = useCallback((frame: RegionRenderFrame) => {
    // Обработчик включается в layout effect после монтирования всех трёх элементов.
    const party = partyRef.current!;
    // Эллипс присутствует при любом уровне разведки.
    const radius = radiusRef.current!;
    // При отсутствии цели маркер остаётся в DOM скрытым.
    const destination = destinationRef.current!;
    renderRegionFrame(
      {
        party,
        radius,
        destination,
        pois: poiRefs.current,
        smoke: smokeRefs.current,
      },
      frame,
      transformRef.current,
    );
  }, []);

  // На паузе нет покадровой отрисовки. Применяем последний участок движения
  // перед остановкой, а также изменения масштаба, фишек и маршрута.
  useLayoutEffect(() => {
    transformRef.current = transform;
    render(controller.getRenderFrame());
  }, [transform, medallions, smokeSources, target, travelMode, paused, controller, render]);

  useLayoutEffect(() => {
    // Surface всегда присутствует в JSX до выполнения layout effect.
    return bindRegionMap(surfaceRef.current!, controller, render, setViewport);
  }, [controller, render]);

  function pointAtClick(event: MouseEvent<HTMLElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return screenToWorld(
      { x: event.clientX - bounds.left, y: event.clientY - bounds.top },
      transform,
    );
  }

  async function copyPoint(point: RegionPoint) {
    const text = `parentId: '${cellId}', regionPosition: { x: ${point.x}, y: ${point.y} }`;
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      // При запрете доступа к буферу координаты можно выделить вручную.
    }
    setPicked((current) => (current?.point === point ? { point, copied } : current));
  }

  function inspectPoint(event: MouseEvent<HTMLDivElement>) {
    // У клавиатурной активации кнопки нет положения указателя.
    if (event.detail === 0) return;
    if (import.meta.env.PROD && !event.shiftKey) {
      setPicked(undefined);
      return;
    }
    const { x, y } = clampRegionPoint(pointAtClick(event), definition.size);
    const point = { x: Math.round(x), y: Math.round(y) };
    setPicked({ point });
    if (event.shiftKey) {
      // Снимаем координаты и поверх медальонов, не отправляя команду движения.
      event.stopPropagation();
      void copyPoint(point);
    }
  }

  function selectGround(event: MouseEvent<HTMLButtonElement>) {
    // Ромб перехватывает наведение, но выбор под ним сохраняет порядок слоёв карты.
    if (event.detail !== 0 && event.target !== event.currentTarget) {
      const poiId = document
        .elementsFromPoint(event.clientX, event.clientY)
        .find((element) => element.hasAttribute('data-poi-id'))
        ?.getAttribute('data-poi-id');
      if (poiId) return controller.moveToPoi(poiId, event.timeStamp);
    }
    // Клавиатурное нажатие не содержит координаты указателя: выбираем точку партии.
    const point =
      event.detail === 0 ? controller.getRenderFrame().partyPosition : pointAtClick(event);
    controller.moveToPoint(point, event.timeStamp);
  }

  return (
    <GameScene className="regionScene">
      {import.meta.env.DEV && (
        <RegionDebugPanel
          automaticProsperity={resolveCellRegionLevels(cell.details.regionParameters).prosperity}
          onApply={(input, timestamp) =>
            controller.updatePlayerProfile(() => applyPlayerTestSettings(input), timestamp)
          }
        />
      )}
      <div
        className="regionMapSurface"
        ref={surfaceRef}
        role="region"
        aria-label={t('regionMap.mapLabel')}
        onClickCapture={inspectPoint}
      >
        <img
          className="regionMapBackground"
          src={definition.background}
          alt=""
          draggable={false}
          style={mapBounds}
        />
        <button
          type="button"
          className="regionMapGround"
          aria-label={t('regionMap.chooseDestination')}
          onClick={selectGround}
          disabled={inCamp}
        >
          <PlayerMarker ref={partyRef} live={live} />
          {live.battles.map((battle) => (
            <BattleMarker key={battle.id} battle={battle} transform={transform} />
          ))}
        </button>
        <div
          className="regionSmokeLayer"
          aria-hidden="true"
          style={{ clipPath: `inset(${mapBounds.top}px ${mapBounds.left}px)` }}
        >
          {smokeSources.map((id) => (
            <Smoke key={id} ref={(element) => bindAnchor(smokeRefs.current, id, element)} />
          ))}
          {live.battleSmoke.map((battle) => (
            <Smoke key={battle.id} battleCenter={worldToScreen(battle, transform)} />
          ))}
        </div>
        <div
          className="regionScoutRadius"
          ref={radiusRef}
          aria-hidden="true"
          style={{ width: radiusX * 2, height: radiusY * 2 }}
        />
        {definition.exits?.map((exit) => (
          <ExitMarker
            key={`exit-${exit.x}-${exit.y}`}
            exit={exit}
            transform={transform}
            disabled={inCamp}
            onSelect={(timestamp) => controller.moveToPoint(exit, timestamp)}
          />
        ))}
        {medallions.map((marker) => (
          <PoiMarker
            key={marker.id}
            ref={(element) => bindAnchor(poiRefs.current, marker.id, element)}
            marker={marker}
            disabled={inCamp}
            selected={
              (target?.type === 'poi' && target.poiId === marker.id) ||
              live.arrivedPoiId === marker.id
            }
            onSelect={(timestamp) => controller.moveToPoi(marker.id, timestamp)}
          />
        ))}
        <div
          className="regionDestination"
          ref={destinationRef}
          role="img"
          aria-label={t('regionMap.destination')}
        />
        <RegionSky bounds={mapBounds} />
      </div>
      <RegionHud controller={controller} live={live} cell={cell} />
      {picked && (
        <div className="regionCoordinates" role="status">
          <span>{t('regionMap.coordinates', { sector: cellId, ...picked.point })}</span>
          {picked.copied === false ? (
            <small>{t('regionMap.copyManually')}</small>
          ) : (
            <GameTooltip label={t('regionMap.copyCoordinatesHint')} placement="top">
              <button
                type="button"
                className="game-button"
                onClick={() => void copyPoint(picked.point)}
              >
                {t(picked.copied ? 'regionMap.copied' : 'regionMap.copy')}
              </button>
            </GameTooltip>
          )}
        </div>
      )}
      <ArrivalPanel controller={controller} live={live} />
      {live.camp && <CampPanel controller={controller} camp={live.camp} />}
      {live.targetLost && (
        <p className="regionNotice poiMetalPanel" role="status">
          {t('regionMap.targetLost')}
        </p>
      )}
    </GameScene>
  );
}
