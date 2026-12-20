import type { FrameDefinitionMap } from '@/types/frame.types';
import type { InitialPoi, PoiTemplateMap } from '@/types/poiContent.types';

/** Открытые места стартовой долины. Координаты привязаны к ориентирам на фоне. */
const landmarks = {
  fixtureExcavator: {
    regionPosition: { x: 244, y: 756 },
    markerIcon: 'excavator',
    medallionSize: 'large',
    title: 'Excavator',
    description: 'The buckets on the giant wheel still hold slabs of pale quarry rock.',
  },
  fixtureRadioTower: {
    regionPosition: { x: 748, y: 584 },
    markerIcon: 'radioTower',
    medallionSize: 'medium',
    title: 'Relay Tower',
    description: 'Above the bend in the river, a red beacon blinks between the dishes.',
  },
  fixtureFarm: {
    regionPosition: { x: 738, y: 1104 },
    markerIcon: 'farm',
    medallionSize: 'medium',
    title: 'Farm',
    description:
      'Fans draw air through the greenhouse filters. Rows of seedlings glow under glass.',
  },
  fixtureSolarFarm: {
    regionPosition: { x: 428, y: 1164 },
    markerIcon: 'solarArray',
    medallionSize: 'medium',
    title: 'Solar Array',
    description: 'The panels tilt in unison as the sun breaks through the clouds.',
  },
  fixtureWaterTower: {
    regionPosition: { x: 1348, y: 540 },
    markerIcon: 'settlement',
    medallionSize: 'large',
    title: 'Tower Settlement',
    description: 'A cluster of prefab homes draws water from the tank overhead.',
  },
  fixtureHarbor: {
    regionPosition: { x: 1264, y: 998 },
    markerIcon: 'settlement',
    medallionSize: 'large',
    title: 'Harbor Town',
    description: 'Workboats crowd the quay. A bridge links the two halves of the town.',
  },
  fixtureForesterCabin: {
    regionPosition: { x: 1270, y: 352 },
    markerIcon: 'cabin',
    medallionSize: 'small',
    title: "Forester's Cabin",
    description:
      'Freshly cut logs lie beside the steps. Light spills through a half-closed shutter.',
  },
  fixturePlayerBase: {
    regionPosition: { x: 580, y: 224 },
    markerIcon: 'playerBase',
    medallionSize: 'large',
    title: 'Base Entrance',
    description: 'A strip of blue light still burns above the blast door in the mountainside.',
  },
  fixtureDogDen: {
    regionPosition: { x: 1040, y: 264 },
    markerIcon: 'den',
    medallionSize: 'medium',
    title: 'Dog Den',
    description: 'Paw prints lead into a cleft in the rock. A low growl comes from inside.',
  },
  fixtureAbandonedCar: {
    regionPosition: { x: 522, y: 506 },
    markerIcon: 'wreck',
    medallionSize: 'small',
    title: 'Wrecked Car',
    description: 'A yellow car sits on the verge, its front wheel missing.',
  },
  fixtureSupplyCache: {
    regionPosition: { x: 588, y: 1416 },
    markerIcon: 'cache',
    medallionSize: 'small',
    title: 'Supply Cache',
    description: 'A pair of orange latches catches the light beneath the roots.',
  },
  fixtureBattlefield: {
    regionPosition: { x: 1048, y: 730 },
    markerIcon: 'battlefield',
    medallionSize: 'small',
    title: 'Battlefield',
    description: 'A helmet hangs from a rifle beside the shattered roadblock.',
  },
} as const;

export const LANDMARK_PLACEMENTS: InitialPoi[] = [];
export const LANDMARK_TEMPLATES: PoiTemplateMap = {};
export const LANDMARK_FRAMES: FrameDefinitionMap = {};

for (const [id, place] of Object.entries(landmarks)) {
  LANDMARK_PLACEMENTS.push({
    id,
    templateId: id,
    parentId: '0-0',
    regionPosition: place.regionPosition,
    details: { discovery: 'revealed' },
  });
  LANDMARK_TEMPLATES[id] = {
    markerIcon: place.markerIcon,
    medallionSize: place.medallionSize,
    actionIds: ['fixture:leaveSite'],
  };
  LANDMARK_FRAMES[id] = {
    title: place.title,
    npcDisplay: 'none',
    narrative: [place.description],
  };
}
