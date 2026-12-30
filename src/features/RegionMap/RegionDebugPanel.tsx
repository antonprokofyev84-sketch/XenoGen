/**
 * Панель для проверки реакций NPC на силу и богатство игрока. До подтверждения
 * введённые строки остаются в форме. Допустимые значения передаются контроллеру,
 * чтобы по ходу движения не менять задним числом уже принятые отрядами решения.
 */
import { useState } from 'react';

import { useGameState } from '@/state/useGameState';
import { isValidPlayerRegionTestInput } from '@/systems/region/playerProfile';
import { t } from '@/systems/text/i18n';
import type { PlayerRegionTestInput } from '@/types/groupArchetype.types';
import { REGION_LEVEL_MAX, REGION_LEVEL_MIN } from '@/types/region.types';

export function RegionDebugPanel({
  automaticProsperity,
  onApply,
}: {
  automaticProsperity: number;
  onApply: (input: PlayerRegionTestInput, timestamp: number) => void;
}) {
  const settings = useGameState((state) => state.party.regionTestSettings);
  const [invalid, setInvalid] = useState(false);
  return (
    <details className="regionDebugPanel poiMetalPanel">
      <summary>{t('regionMap.debugSettings')}</summary>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const prosperity = form.get('playerProsperity');
          const input = {
            playerPower: Number(form.get('playerPower')),
            playerProsperity: prosperity === '' ? null : Number(prosperity),
          };
          const valid = isValidPlayerRegionTestInput(input);
          setInvalid(!valid);
          if (valid) onApply(input, event.timeStamp);
        }}
      >
        <label>
          {t('regionMap.playerPower')}
          <input
            name="playerPower"
            type="number"
            step="any"
            required
            defaultValue={settings.playerPower}
          />
        </label>
        <label>
          {t('regionMap.playerProsperity')}
          <input
            name="playerProsperity"
            type="number"
            min={REGION_LEVEL_MIN}
            max={REGION_LEVEL_MAX}
            step="1"
            placeholder={t('regionMap.automaticValue', { value: automaticProsperity })}
            defaultValue={settings.playerProsperity}
          />
        </label>
        <button type="submit" className="game-button">
          {t('regionMap.applySettings')}
        </button>
        {invalid && <p role="alert">{t('regionMap.invalidSettings')}</p>}
      </form>
    </details>
  );
}
