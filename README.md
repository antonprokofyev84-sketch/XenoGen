# XenoGen

Браузерная RPG в мире кибер-постапокалипсиса: карта регионов и POI,
статичные иллюстрации, диалоги, отряд, ресурсы и квесты.

## Запуск

Node.js 22.12+; CI использует Node 22.

```sh
npm ci
npm run dev
```

В новой игре [караван с охраной](docs/new/region-map-concept.md#маршруты-караванов)
стоит у левого края карты. Наведи курсор на `Caravan`, чтобы увидеть цель рейса.
Для наблюдения за остановками на ферме или в порту удобно выбрать скорость ×4.

Для проверки засады запусти `npm run dev -- --mode escort`, для полной карты
с тестовыми POI — `npm run dev -- --mode fixtures`. После смены режима начни новую игру.

## Команды

| Команда                           | Назначение                    |
| --------------------------------- | ----------------------------- |
| `npm run build`                   | TypeScript и production build |
| `npm run preview`                 | Просмотр production build     |
| `npm test` / `npm run test:watch` | Vitest                        |
| `npm run lint`                    | ESLint                        |
| `npm run format:check`            | Проверка форматирования       |

Push в `main` запускает deployment на GitHub Pages; base path — `/XenoGen/`.

[Правила работы с кодом](AGENTS.md) · [Документация](docs/new/README.md)
