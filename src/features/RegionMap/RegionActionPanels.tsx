/**
 * Панели команд, доступных после остановки на карте. ArrivalPanel предлагает
 * войти в место или поговорить с отрядом. CampPanel управляет стоянкой, отдыхом
 * и сном. Срок и перехваты рассчитывают системы региональной карты.
 */
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { REGION_CAMP_REST_MINUTES } from '@/data/region.rules';
import type { RegionController, RegionHudState } from '@/features/RegionMap/RegionController';
import { t } from '@/systems/text/i18n';
import {
  POI_ENTRY_BLOCK_LABELS,
  resolvePoiDisplayName,
} from '@/systems/world/locationPresentation';
import type { RegionCamp } from '@/types/region.types';

export function ArrivalPanel({
  controller,
  live,
}: {
  controller: RegionController;
  live: RegionHudState;
}) {
  const { medallions, entryBlock } = live;
  const offeredPoi = medallions.find(({ id }) => id === live.arrivedPoiId);
  if (!offeredPoi) return null;
  const offeredGroup = POI_TEMPLATES[offeredPoi.templateId].movement !== undefined;
  const arrivalPrompt = offeredGroup ? 'regionMap.talkPrompt' : 'regionMap.enterPrompt';
  return (
    <section className="regionActionPanel poiMetalPanel" aria-label={t('regionMap.arrival')}>
      <h2>{resolvePoiDisplayName(offeredPoi.templateId)}</h2>
      <p>{entryBlock ? POI_ENTRY_BLOCK_LABELS[entryBlock] : t(arrivalPrompt)}</p>
      <div className="regionActionButtons">
        <button
          type="button"
          className="game-button"
          disabled={entryBlock !== undefined}
          onClick={() => controller.confirmEntry()}
        >
          {t(offeredGroup ? 'regionMap.talk' : 'regionMap.enter')}
        </button>
        <button type="button" className="game-button" onClick={() => controller.declineEntry()}>
          {t(offeredGroup ? 'regionMap.partWays' : 'regionMap.stayOutside')}
        </button>
      </div>
    </section>
  );
}

export function CampPanel({
  controller,
  camp,
}: {
  controller: RegionController;
  camp: RegionCamp;
}) {
  return (
    <section className="regionActionPanel poiMetalPanel" aria-label={t('regionMap.camp')}>
      <h2>{t('regionMap.camp')}</h2>
      {camp.type === 'idle' ? (
        <>
          <p>{t('regionMap.campPrompt')}</p>
          <div className="regionActionButtons">
            {REGION_CAMP_REST_MINUTES.map((minutes) => (
              <button
                type="button"
                className="game-button"
                key={minutes}
                onClick={(event) => controller.rest(minutes, event.timeStamp)}
              >
                {t('regionMap.restHours', { count: minutes / 60 })}
              </button>
            ))}
            <button
              type="button"
              className="game-button"
              onClick={(event) => controller.sleep(event.timeStamp)}
            >
              {t('regionMap.sleep')}
            </button>
            <button
              type="button"
              className="game-button"
              onClick={(event) => controller.packCamp(event.timeStamp)}
            >
              {t('regionMap.packCamp')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p>
            {t(camp.type === 'sleep' ? 'regionMap.sleeping' : 'regionMap.resting', {
              time: new Date(camp.until).toLocaleTimeString('en-GB', {
                hour: '2-digit',
                minute: '2-digit',
              }),
            })}
          </p>
          <div className="regionActionButtons">
            <button
              type="button"
              className="game-button"
              onClick={(event) => controller.stopRest(event.timeStamp)}
            >
              {t('regionMap.stopRest')}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
