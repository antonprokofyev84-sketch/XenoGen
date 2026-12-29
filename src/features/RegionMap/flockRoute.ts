/**
 * Выбирает сторону и высоты начала и конца пролёта птиц для RegionSky в процентах
 * от высоты карты. Используем отдельный источник случайности, чтобы число пролётов
 * не влияло на следующий бросок разведки или боя в игре.
 */
export function createFlockRoute() {
  const [side, start, end] = crypto.getRandomValues(new Uint8Array(3));
  // Запас по краям оставляет место для обеих сторон строя.
  const height = (value: number) => 10 + (value / 255) * 80;
  return { fromRight: side < 128, start: height(start), end: height(end) };
}
