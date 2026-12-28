# Документация XenoGen

[Идеи и открытые вопросы](ideas.md) собирают предложения по игре и ссылки на подробные концепции.
В таблицах ниже выберите документ для конкретного правила. При изменении правила
обновляйте его в одном месте, а в смежных разделах оставляйте ссылку.
Точная структура данных задана в [типах](../../src/types/).

[Регион](#регион) · [Мир](#мир-и-персонажи) · [Сцены](#сцены-и-контент) · [Дизайн](#проекты-механик) · [Код карты](#где-искать-код-региональной-карты) · [Архив](#история-проекта)

## Регион

| Документ | Что в нём искать |
| --- | --- |
| [Карта и действия игрока](region-map-concept.md) | Управление временем, движение, лагерь, разведка и общий расчёт обнаружения |
| [Отряды](region-groups.md) | Занятия, характеристики, скорость и темп |
| [Реакции](region-reactions.md) | Наблюдение, память о целях, отношения фракций, погоня и бегство |
| [Караваны и охрана](region-caravans.md) | Остановки, сопровождение и сбор после разрыва колонны |
| [Встречи с игроком](region-encounters.md) | Прибытие, перехват, выбор сцены и защита цели |
| [Базы и гарнизоны](region-bases.md) | Численность, пополнение и отправка отряда на примере логова |
| [Сражения NPC](region-battles.md) | Контакт отрядов, помощь, залпы, потери, видимость и место битвы |
| [Симуляция региона](region-simulation.md) | Снимок карты, фоновый расчёт, создание POI и запись изменений в мир |
| [Отрисовка карты](region-map-ui.md) | Проекция, слои, фишки, HUD, кадры и эффекты |
| [Сценарии проверки](region-group-behavior-review.md) | Расстановки, маршруты, пограничные случаи и команды для повторения прогонов |
| [Баланс](region-balance.md) | Результаты прогонов боёв и подкреплений, ориентиры для логова |

## Мир и персонажи

| Документ | Что в нём искать |
| --- | --- |
| [Время и дневные события](world-time.md) | Порядок полуночи, дневные правила POI и источник случайности |
| [Клетки](cell-initial-data-design.md) | Идентификаторы, начальные данные и посещения регионов |
| [Параметры региона](RegionParameters.md) | Шкалы, локальные уровни POI и изменение значений клетки |
| [POI](poi-initial-data-design.md) | Размещение, шаблоны, слоты и жизненный цикл места |
| [NPC](npc-initial-data-design.md) | Идентичность, расписания, занятость и знакомство |
| [Персонаж](character-current-functionality.md) | Реализация характеристик, навыков, трейтов и состояния персонажа |

## Сцены и контент

| Документ | Что в нём искать |
| --- | --- |
| [Frames](frame-initial-data-design.md) | Имена сцен, повествование, фон и отображение NPC |
| [Actions](action-initial-data-design.md) | Условия, стоимость, проверки, результаты и переходы |
| [Взаимодействие](interaction-runtime-state-design.md) | Контекст, память, исполнение, источники эффектов, текущий текст и история |
| [Interceptors](interceptors-design.md) | События входа и их очередь |
| [Напряжение и вход в POI](tension-force-exit-and-poi-entry.md) | Принудительный выход и блокировки входа |
| [Квесты](quest-system-design.md) | Стадии, привязки, переменные, журнал и таймеры |
| [Валидация](validation-contract.md) | Контракт и покрытие проверок начальных данных |
| [Экран POI](poi-ui-design.md) | Композиция, управление и общие компоненты интерфейса |
| [Изображения](visual-assets.md) | Подготовка, размеры, хранение и загрузка ассетов |

## Проекты механик

Эти документы описывают целевой дизайн. Степень реализации зависит от механики.

- [Партия, инвентарь, проверки и стамина](stamina-and-party-design.md)
- [Тактическая боевая система](combat-system-concept.md)
- [Торговля и формулы баланса](TradeSystem.md)

## Где искать код региональной карты

[Устройство симуляции](region-simulation.md#runtime-данные) объясняет, как связаны
[состояние мира](../../src/state/gameSlices/world.ts), [дерево POI](../../src/state/gameSlices/poi.ts),
[снимок региона](../../src/systems/region/snapshot.ts) и [запись в мир](../../src/systems/world/regionSimulation.ts).

В каждой строке файлы перечислены в порядке, в котором удобно проследить событие.

| Что хочу понять | С чего начать |
| --- | --- |
| Откуда берутся объекты новой игры | [Запуск мира](../../src/systems/world/newGameBootstrap.ts) → [расстановка](../../src/data/initial/pois.ts) и [шаблоны](../../src/data/initial/poiTemplates.ts) → [создание экземпляров](../../src/systems/world/initialWorldFactory.ts) |
| Что происходит после клика по карте | [RegionMap](../../src/features/RegionMap/RegionMap.tsx) → [контроллер и часы](../../src/features/RegionMap/RegionController.ts) → [команды игрока](../../src/systems/region/playerCommands.ts) → [шаг карты](../../src/systems/region/stepRegion.ts) → [движение и события NPC](../../src/systems/region/groupStep.ts) |
| Почему отряд заметил цель и побежал за ней | [Разведка NPC](../../src/systems/region/groupAwareness.ts) → [шансы реакции](../../src/systems/region/groupReaction.ts) → [выбор манёвра](../../src/systems/region/groupManeuver.ts) → [движение](../../src/systems/region/groupMovement.ts) |
| Где настроить поведение фракции | [Фракция](../../src/data/initial/factions.ts) → [окна действий](region-reactions.md#окна-действий-фракции) и [отношения](../../src/data/initial/factionRelations.ts) → [параметры отряда](../../src/systems/region/groupProfile.ts) |
| Кто решает, помогать ли каравану | [Приказ охране](../../src/systems/region/groupEscort.ts) и [решение добровольца](../../src/systems/region/groupAssistance.ts) → [прибытие подкрепления](../../src/systems/region/groupContacts.ts) |
| Как погоня превращается в бой и что остаётся после него | [Контакт](../../src/systems/region/groupContacts.ts) → [залпы и потери](../../src/systems/region/groupBattle.ts) → [расчёт места битвы](../../src/systems/region/battlefield.ts) → [новый POI](../../src/systems/region/createRegionPlace.ts) |
| Что происходит с картой за время разговора в таверне | [Выход из POI в returnToRegionDraft](../../src/state/gameSlices/world.ts) → [расчёт пропущенного времени](../../src/systems/world/regionSimulation.ts) → [действия NPC без игрока](../../src/systems/region/catchUpGroups.ts) |
| Почему в полночь появился новый патруль | [Дневные правила](../../src/systems/world/dayPass.ts) → [распределение бойцов базы](../../src/systems/region/groupReinforcement.ts) → [отправка отряда](../../src/systems/region/spawnGroup.ts) |
| Почему виден дым, а значка боя ещё нет | [Разведка игрока](../../src/systems/region/playerScouting.ts) → [видимые сведения](../../src/systems/region/groupPresentation.ts) → [слои карты](../../src/features/RegionMap/RegionMap.tsx) и [значки](../../src/features/RegionMap/RegionMarkers.tsx) |

Для проверки всей цепочки на одном примере есть [сценарии сражений](../../src/features/RegionMap/regionBattles.test.ts).
В тесте `removes the caravan once` караван гибнет раньше охраны, а бой продолжается,
пока игрок находится в городе.

## История проекта

Остальные файлы в `docs/`, включая `docs/old/`, — исторические материалы.
[game.md](../game.md) сохраняет развёрнутый игровой замысел,
[interaction_frame_action_design_v2.md](../interaction_frame_action_design_v2.md) —
мотивацию перехода к Frames/Actions. Для действующих правил используйте разделы выше.
