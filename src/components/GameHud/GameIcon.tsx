export type GameIconName =
  | 'journal'
  | 'camp'
  | 'stealth'
  | 'health'
  | 'money'
  | 'food'
  | 'scrap'
  | 'region'
  | 'dawn'
  | 'sun'
  | 'moon'
  | 'dialogue'
  | 'quest'
  | 'trade'
  | 'rest'
  | 'interaction'
  | 'bag'
  | 'map'
  | 'party'
  | 'settings'
  | 'history'
  | 'back'
  | 'person'
  | 'cube'
  | 'pause'
  | 'play'
  | 'stamina'
  | 'prosperity'
  | 'techLevel'
  | 'contamination'
  | 'threat'
  | 'chevronUp'
  | 'chevronDown'
  | 'previous'
  | 'next';
const paths: Record<GameIconName, string> = {
  journal: 'M5 3h15v15H6a2 2 0 0 0 0 4h14M4 20V5q0-2 2-2m2 0v15m3-10h6m-6 4h4m3 6v4',
  camp: 'M9.5 2.5 21 20H3L14.5 2.5M7 20l5-8 5 8M1 20h22M12 12v8',
  stealth: 'M2 3 22 21M3 8a18 18 0 0 0-2 4q6 10 15 6M8 5q9-2 15 7l-3 4m-11-6a4 4 0 0 0 5 5',
  health: 'M12 21C9 18 2 13.7 2 8a5.4 5.4 0 0 1 10-2.5A5.4 5.4 0 0 1 22 8c0 5.7-7 10-10 13Z',
  money: 'm3 7 9-5 9 5v10l-9 5-9-5zM15 8H9v8h6M7 12h6',
  food: 'M4.5 5c0-3.6 15-3.6 15 0s-15 3.6-15 0v14c0 3.8 15 3.8 15 0V5M5 16c3 2.5 11 2.5 14 0M9 5h4m-1 5v5m-2.5-2.5h5',
  scrap:
    'M2 16 5 9l8-1 4 6-3 7-8 1zM9 7l2-4 8-1 4 6-2 7-3 1M6.5 15a3 3 0 1 0 6 0 3 3 0 1 0-6 0M15 7a2.9 2.9 0 0 1 2.5 4',
  region: 'M1 20 9 5l4 7 3-5 7 13H1ZM6 12l3 1 1-3m3 2 4 8m-3-9 2 2 2-1',
  dawn: 'M2 17h20M6 20h12M6 15a6 6 0 0 1 12 0M12 2v3M3.3 6.5l2 2m13.4 0 2-2M1 13h2m18 0h2',
  sun: 'M12 6a6 6 0 1 0 0 12 6 6 0 1 0 0-12M12 1v2m0 18v2M1 12h2m18 0h2M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2',
  moon: 'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z',
  pause: 'M8 5v14M16 5v14',
  play: 'm7 4 13 8-13 8V4Z',
  stamina: 'm14 2-9 12h7l-2 8 9-12h-7l2-8Z',
  prosperity:
    'M3 6a6 3 0 1 0 12 0 6 3 0 1 0-12 0Zm0 0v9c0 4 12 4 12 0V6M3 11c0 4 12 4 12 0M18 8c4 0 4 3 0 4m0 0c4 0 4 3 0 4m0 0c4 0 4 3 0 4',
  techLevel: 'M6 6h12v12H6ZM9 9h6v6H9ZM9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3M18 9h3m-3 6h3',
  contamination:
    'M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0ZM9 4a9 9 0 0 0-6 7h5l2-3Zm6 0a9 9 0 0 1 6 7h-5l-2-3ZM7 18a9 9 0 0 0 10 0l-3-4h-4Z',
  threat:
    'M9 18v3h6v-3h1a4 4 0 0 0 4-4V9a8 8 0 0 0-16 0v5a4 4 0 0 0 4 4h1ZM12 12l-1 3h2ZM7.5 10a1 1 0 1 0 2 0 1 1 0 1 0-2 0Zm7 0a1 1 0 1 0 2 0 1 1 0 1 0-2 0Z',
  chevronUp: 'm6 15 6-6 6 6',
  chevronDown: 'm6 9 6 6 6-6',
  previous: 'm15 5-7 7 7 7',
  next: 'm9 5 7 7-7 7',
  dialogue: 'M20 11a8 8 0 0 1-8 7H7l-4 3 1-6a8 8 0 1 1 16-4Z',
  quest: 'm12 3 2.8 5.8 6.4.9-4.6 4.5 1.1 6.3L12 17.5l-5.7 3 1.1-6.3-4.6-4.5 6.4-.9Z',
  trade: 'm4 9 3-5h10l3 5M3 9h18l-2 11H5L3 9Zm5 3v5m4-5v5m4-5v5',
  rest: 'M3 19V6m0 9h18v4M3 10h5v5m0-5h9a4 4 0 0 1 4 4v1',
  interaction: 'm9 12-1-5a2 2 0 0 1 4-1l1 5 2-3 5 2-1 8-5 3-7-4-3-5 2-2 3 2',
  bag: 'M7 7V5a5 5 0 0 1 10 0v2M5 7h14l2 14H3L5 7Zm3 5h8v5H8Z',
  map: 'm3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2V5Zm6-2v16m6-14v16',
  party:
    'M8 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM2 21v-3a6 6 0 0 1 12 0v3m2-10a4 4 0 0 0 0-8m1 12a5 5 0 0 1 5 5v1',
  settings:
    'm9 3-1 3-3 1-2 4 2 2v3l3 2 1 3h6l1-3 3-2v-3l2-2-2-4-3-1-1-3H9Zm6 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  history: 'M3 4v6h6M4 9a8 8 0 1 1-1 7m9-10v6l4 2',
  back: 'm10 5-7 7 7 7M3 12h18',
  person: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM3 22a9 9 0 0 1 18 0',
  cube: 'm12 2 10 5v10l-10 5-10-5V7l10-5ZM2 7l10 5 10-5M12 12v10',
};
export function GameIcon({ name }: { name: GameIconName }) {
  return (
    <svg
      className="poiIcon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
