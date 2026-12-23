# Документация XenoGen

Каждое правило имеет один основной документ. Типы в `src/types/` задают точную
структуру данных; документы объясняют семантику и связи. При изменении контракта
обновляется его основной раздел, а ссылки остаются ссылками.

## Контракты

| Документ | Ответственность |
| --- | --- |
| [Клетки](cell-initial-data-design.md) | ID, initial-данные и посещения регионов |
| [POI](poi-initial-data-design.md) | Placements, templates, slots и жизненный цикл узлов |
| [NPC](npc-initial-data-design.md) | Идентичность, расписания, occupancy и знакомство |
| [Frames](frame-initial-data-design.md) | Имена Frames, narrative, фон и `npcDisplay` |
| [Actions](action-initial-data-design.md) | Авторские условия, стоимость, checks, results и transitions |
| [Interaction runtime](interaction-runtime-state-design.md) | Контекст, память, исполнение, текущий текст и история |
| [Interceptors](interceptors-design.md) | Авторские события входа и их очередь |
| [Tension и вход в POI](tension-force-exit-and-poi-entry.md) | Напряжение, force exit и блокировки входа |
| [Квесты](quest-system-design.md) | Стадии, привязки, переменные, журнал и таймеры |
| [Региональные параметры](RegionParameters.md) | Шкалы, локальные уровни POI и изменение региона |
| [Региональная карта](region-map-concept.md) | Движение, разведка, [охрана караванов](region-map-concept.md#сопровождение-каравана), [встречи](region-map-concept.md#выбор-сцены-встречи), лагерь и синхронизация с миром |
| [Базы и численность отрядов](region-bases.md) | Логово собак, отправка и защита патрулями, [сценарии приёмки](region-bases.md#сценарии-приёмки) |
| [Сражения NPC](region-battles.md) | Контакты, [боевые тики и потери](region-battles.md#боевой-тик), [разведка](region-battles.md#видимость-боя) и [места битв](region-battles.md#место-битвы) |
| [Валидация](validation-contract.md) | Проверки initial-данных и точки запуска validator |
| [POI UI](poi-ui-design.md) | Композиция экрана, управление и общие UI-компоненты |
| [Изображения](visual-assets.md) | Подготовка, размеры, хранение и загрузка ассетов |

## Где искать код региональной карты

У региона есть два представления. В [основном сторе](../../src/state/gameSlices/world.ts)
хранятся часы мира и состояние регионов, а в [дереве POI](../../src/state/gameSlices/poi.ts)
живут места и отряды. [snapshot.ts](../../src/systems/region/snapshot.ts) собирает из них
рабочую копию одной клетки для расчёта движения и боёв. Как изменения попадают обратно
в мир, показано в [regionSimulation.ts](../../src/systems/world/regionSimulation.ts).

В каждой строке файлы перечислены в порядке, в котором удобно проследить событие.

| Что хочу понять | С чего начать |
| --- | --- |
| Откуда берутся объекты новой игры | [Запуск мира](../../src/systems/world/newGameBootstrap.ts) → [расстановка](../../src/data/initial/pois.ts) и [шаблоны](../../src/data/initial/poiTemplates.ts) → [создание экземпляров](../../src/systems/world/initialWorldFactory.ts) |
| Что происходит после клика по карте | [RegionMap](../../src/features/RegionMap/RegionMap.tsx) → [команды и часы контроллера](../../src/features/RegionMap/RegionController.ts) → [шаг карты](../../src/systems/region/stepRegion.ts) → [движение и события NPC](../../src/systems/region/groupStep.ts) |
| Почему отряд заметил цель и побежал за ней | [Разведка NPC](../../src/systems/region/groupAwareness.ts) → [шансы реакции](../../src/systems/region/groupReaction.ts) → [выбор манёвра](../../src/systems/region/groupManeuver.ts) → [движение](../../src/systems/region/groupMovement.ts) |
| Где настроить поведение фракции | [Фракция](../../src/data/initial/factions.ts) → [профиль реакции](../../src/data/initial/reactionProfiles.ts) и [отношения](../../src/data/initial/factionRelations.ts) → [параметры конкретного отряда](../../src/systems/region/groupProfile.ts) |
| Кто решает, помогать ли каравану | [Приказ охране](../../src/systems/region/groupEscort.ts) и [решение добровольца](../../src/systems/region/groupAssistance.ts) → [прибытие подкрепления](../../src/systems/region/groupContacts.ts) |
| Как погоня превращается в бой и что остаётся после него | [Контакт](../../src/systems/region/groupContacts.ts) → [залпы и потери](../../src/systems/region/groupBattle.ts) → [расчёт места битвы](../../src/systems/region/battlefield.ts) → [новый POI](../../src/systems/region/createRegionPlace.ts) |
| Что происходит с картой за время разговора в таверне | [Выход из POI в returnToRegionDraft](../../src/state/gameSlices/world.ts) → [расчёт пропущенного времени](../../src/systems/world/regionSimulation.ts) → [действия NPC без игрока](../../src/systems/region/catchUpGroups.ts) |
| Почему в полночь появился новый патруль | [Дневные правила](../../src/systems/world/dayPass.ts) → [распределение бойцов базы](../../src/systems/region/groupReinforcement.ts) → [отправка отряда](../../src/systems/region/spawnGroup.ts) |
| Почему виден дым, а значка боя ещё нет | [Разведка игрока](../../src/systems/region/playerScouting.ts) → [видимые сведения](../../src/systems/region/groupPresentation.ts) → [слои карты](../../src/features/RegionMap/RegionMap.tsx) и [значки](../../src/features/RegionMap/RegionMarkers.tsx) |

Для проверки всей цепочки на одном примере есть [сценарии сражений](../../src/features/RegionMap/regionBattles.test.ts).
В тесте `removes the caravan once` караван гибнет раньше охраны, а бой продолжается,
пока игрок находится в городе.

## Черновики и backlog

- [Создание POI в симуляции](region-map-concept.md#создание-poi-в-симуляции) — размещение новых мест между синхронизациями с миром.
- [Персонаж: реализация и идеи](character-current-functionality.md) — текущий код и отдельный обзор целевого дизайна, исторических идей и открытых вопросов для переработки персонажа.
- [Поведение групп — сценарии приёмки](region-group-behavior-review.md) — регрессия региональных правил, сравнение FPS и проверка ресурсов экрана.
- [Бой](combat-system-concept.md) — концепция новой боевой системы.
- [Торговля](TradeSystem.md) — формулы и варианты торгового баланса.
- [Backlog](ideas.md) — открытые вопросы и идеи для следующих задач.

## История проекта

Остальные файлы в `docs/`, включая `docs/old/`, — исторические материалы.
[game.md](../game.md) сохраняет развёрнутый игровой замысел,
[interaction_frame_action_design_v2.md](../interaction_frame_action_design_v2.md) —
мотивацию перехода к Frames/Actions. Текущие правила описаны в таблице выше.
