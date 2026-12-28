import { afterEach, expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import { ESCORT_PLACEMENTS, ESCORT_TEMPLATES } from '@/data/initial/fixtures/escort.fixture';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { assertValidInitialData } from '@/systems/validation/validateInitialData';
import { runPoiDayPass } from '@/systems/world/dayPass';
import { createInitialWorld, normalizePoiDetails } from '@/systems/world/initialWorldFactory';

afterEach(() => configureGameRng({ mode: 'random' }));

it('inherits a missing faction before linking escorts and picks hired guards just once', () => {
  const bundle = createInitialDataBundle();
  const mercenaryFactions = ['mercenarys', 'mercenaryGuards'];
  const placements = ESCORT_PLACEMENTS.map((poi) => {
    if (poi.id === 'fixtureHiredGuard') return { ...poi, mercenaryFactions, details: {} };
    if (poi.id === 'fixtureCaravan' || poi.id === 'fixturePatrol')
      return { ...poi, details: { ...poi.details, faction: undefined } };
    return poi;
  });
  const poisByCell = { ...bundle.poisByCell, '0-0': placements };
  const poiTemplates = { ...bundle.poiTemplates, ...ESCORT_TEMPLATES };
  configureGameRng({ mode: 'seeded', seed: 808 });
  assertValidInitialData({ ...bundle, poisByCell, poiTemplates });
  const world = createInitialWorld(bundle.cells, poisByCell, poiTemplates);

  const rng = createSeededRng(808);
  expect(world.fixtureCaravan.details).toMatchObject({ faction: 'traders' });
  expect(world.fixturePatrol.details).toMatchObject({ faction: 'raiders' });
  expect(world.fixtureHiredGuard).toMatchObject({
    details: { faction: mercenaryFactions[Math.floor(rng() * mercenaryFactions.length)] },
    group: { employerFactionId: 'traders' },
  });
  expect(gameRng()).toBe(rng());
});

it('inherits undefined template fields and keeps explicit permanent and zero values', () => {
  const template = {
    details: { lifetimeDaysLeft: 2, discoveryDifficulty: 20, faction: 'traders' },
  };
  const missing = {
    lifetimeDaysLeft: undefined,
    discoveryDifficulty: undefined,
    faction: undefined,
  };
  expect(normalizePoiDetails(missing, template)).toEqual(normalizePoiDetails({}, template));
  expect(normalizePoiDetails(missing, template)).toMatchObject(template.details);
  const explicit = { lifetimeDaysLeft: null, discoveryDifficulty: 0, faction: 'independents' };
  expect(normalizePoiDetails(explicit, template)).toMatchObject(explicit);
});

it('changes raw parameters only in the world that crossed midnight', () => {
  const { cells, poisByCell, poiTemplates } = createInitialDataBundle();
  const sharedCells = structuredClone(cells);
  const first = createInitialWorld(sharedCells, poisByCell, poiTemplates);
  const second = createInitialWorld(sharedCells, poisByCell, poiTemplates);
  configureGameRng({ mode: 'seeded', seed: 1 });
  runPoiDayPass(first, poiTemplates, 1440, {});

  expect(first['1-0'].details).toMatchObject({ regionParameters: { contamination: 521 } });
  expect(second['1-0'].details).toMatchObject({ regionParameters: { contamination: 520 } });
  expect(sharedCells).toEqual(cells);
});
