# Валидация initial-данных

Реализация: [validateInitialData.ts](../../src/systems/validation/validateInitialData.ts).
`createInitialDataBundle()` передаёт канонические реестры валидатору.
`validateInitialData(bundle)` возвращает issues с путём и сообщением;
`assertValidInitialData(bundle)` выбрасывает ошибку при наличии issues.
Dev entry point выводит их в консоль; для автоматической проверки используй assert.

Actions и Frames проверяются на совпадающие ID между частями реестра при сборке.
Повтор ключа вызывает ошибку с именем реестра и ID до вызова валидатора.
Слияние выполняет [mergeDefinitionMaps](../../src/data/initial/mergeDefinitionMaps.ts).

## Контракт проверок

Таблица задаёт обязательные инварианты authoring-данных. Это требования к
валидации; фактическое покрытие текущей реализации указано ниже отдельно.
Форму типизированных definitions дополнительно ограничивает TypeScript.

| Группа         | Проверки                                                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Ссылки         | Frames, Actions, Interceptors, templates, родители POI, NPC, предметы, фракции, квесты и стадии                              |
| Структура      | Полнота расписаний и региональных параметров, обязательные `gender` и initialStage, ровно одно result/check, обе ветки check |
| Топология      | Корректность Cell ID, существующие родители, ацикличность дерева и принадлежность root cell                                  |
| Идентификаторы | Грамматика Frame IDs, уникальность slot IDs и ссылок внутри списков                                                          |
| Числа          | Конечность, вероятности, положительные сроки/лимиты, допустимые расходы и веса                                               |
| Регионы        | Диапазоны raw/уровней и целые modifiers                                                                                      |
| Контент        | Категории Actions, непустой заданный Frame title, форма narrative и effects                                                  |
| Квесты         | Валидные targets, стадии и vars, один lifecycle-effect на квест в одном effects-блоке                                        |
| Источники      | Дубли Actions/Interceptors внутри одного root-контекста и несколько статических работ у NPC                                  |

Разные стадии одного квеста считаются взаимоисключающими и могут повторять привязку.
Привязки разных квестов могут работать одновременно: их конфликт проверяется.

Числовые правила следуют профильным типам и документам:
[Actions](action-initial-data-design.md), [POI](poi-initial-data-design.md),
[клетки](cell-initial-data-design.md), [квесты](quest-system-design.md),
[регионы](RegionParameters.md). `ActionTransition.time` проверяется как конечное
неотрицательное число в прямых, взвешенных результатах и обеих ветках check.

### Числа и начальные состояния

Все authored numbers должны быть конечными. Дополнительно:

| Поля                                                                                 | Требование                                                                   |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `cost.money`, `cost.stamina`, `cost.time`, `transition.time`                         | Неотрицательные числа                                                        |
| `cost.items[*].count`                                                                | Положительное целое                                                          |
| `appearanceChance`, `check.chance`, slot/day-effect `chance`                         | `0..1`                                                                       |
| `weight`                                                                             | Неотрицательный, суммарный вес набора положителен                            |
| `executionLimit.perDay/total`, quest `timeLimit.days`, `disablePoiEntryForDays.days` | Положительные целые                                                          |
| POI `lifetimeDaysLeft`                                                               | `null` или положительное целое; `0` возникает только при истечении в runtime |
| Cell `explorationDaysLeft`                                                           | `null` или неотрицательное целое                                             |
| `entryDisabledDaysLeft`                                                              | При наличии положительное целое; при нуле поле удаляется                     |
| `addMoney.amount`, `addItem.count`, `removeItem.count`                               | Положительные конечные числа                                                 |

`isDiscovered` в placement и `isEntryDisabled` задаются только как `true`;
обычное начальное состояние выражается отсутствием поля.
Региональные числа проверяются по [единицам и диапазонам региона](RegionParameters.md).

### Контекстные ссылки

Conditions с неявным субъектом и effects с текущей целью должны размещаться
там, где эта цель разрешима. Например, `affection` без `npcId` требует
NPC-контекст. В `onExpire` квестовых таймеров валидатор отклоняет `$currentPoi`,
`markCurrentPoiForRemoval`, `changeRegionParameter` и `modifyTension`. Явные
цели блокировки входа проверяются по ID экземпляров POI из initial-данных.
Поля целей и поведение после удаления POI описаны в [контракте Actions](action-initial-data-design.md#transitions-и-цели-effects).
Личность NPC определяется runtime-контекстом, а не префиксом Frame ID.

## Фактическое покрытие и runtime

`validateInitialData` уже проверяет основные ссылки definitions, наличие
time slots, категории Actions, gender и фракцию NPC, грамматику Frame ID,
quest targets/lifecycle-effects, ряд диапазонов, root-дубли и static work candidates.
`ActionTransition.time` проверяется в прямых и взвешенных результатах и обеих ветках.
Явные цели переходов `poi` и `relocateToPoi` проверяются по ID экземпляров POI
и клеток в initial-данных.

Покрытие контракта остаётся частичным. Подтверждённые расхождения:

- Для статического cost проверяются item IDs, но не числовые значения расходов;
  общая проверка конечности всех effect arguments также не реализована.
- У Interceptors проверяется `appearanceChance`, но нет симметричной Actions
  проверки чисел `executionLimit` и `check.chance`.
- Проверяется существование parent ID, но не вся топология: циклы и соответствие
  root cell цепочке родителей. Наличие time slots ещё не проверяет все допустимые
  значения расписания; полная фиксированная сетка также не проверяется.
- `ActionNumber`-функции не исполняются initial-валидатором, а текущие
  `resolveActionNumber` / `resolveActionCost` не проверяют диапазоны и конечность
  вычисленного результата. Проверка наличия ресурсов перед оплатой не заменяет
  такую проверку.

Для вычисляемых значений действуют те же числовые ограничения контракта.
Доведение этих проверок до полного покрытия — задача реализации, а не уже
гарантированное свойство executor.

`$npc`, `{$npc}` и `npcDisplay: always` требуют фактического NPC-контекста.
Runtime проверяет `npcDisplay: always` при открытии Frame. `$npc` в `speakerId`
и `{$npc}` в тексте проверяются при создании снимка narrative.
Полного reachability-анализа переиспользуемых Frames в initial-валидаторе нет.
Существующая проверка для `$npc` в speaker и `always` использует `/` в Frame ID
как признак slot-контекста. Это более узкое ограничение реализации, чем
[контракт именования Frames](frame-initial-data-design.md#идентификаторы),
допускающий контентные IDs по NPC или квесту.

Назначения `poiId + slotId → npcId`, совместимость schedule и единственное
текущее размещение относятся к [occupancy](npc-initial-data-design.md#расписания-и-occupancy),
а не к immutable initial-набору.

Повреждённые авторские данные исправляются в definitions. Runtime сохраняет
однозначность данных вместо дедупликации повторяющихся источников.
