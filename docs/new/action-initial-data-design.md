# Actions

Формат: [action.types.ts](../../src/types/action.types.ts),
[условия](../../src/types/condition.types.ts), [effects](../../src/types/gameEffect.types.ts).
Реестр: `src/data/initial/actions.ts`.
[Порядок исполнения и времени](interaction-runtime-state-design.md#исполнение-action).

## Definition

Action задаёт `label` и один из вариантов:

- `result`: один результат или массив взвешенных результатов;
- `check`: проверка `stat`, `skill` или `chance` с обязательными `onSuccess` и `onFail`.

Результат содержит `narrative`, `effects` и `transition`. Пустой результат `{}`
допустим. `category` определяет иконку: `dialogue`, `quest`, `trade`, `rest`,
`interaction`; default — `interaction`, квестовый источник получает `quest`.
ID Action — ключ `ACTION_DEFINITIONS`; один definition можно использовать в разных Frames.
Registry можно собирать из модулей по POI, NPC или квестам. Definition остаётся
immutable, а лимиты и результаты появления хранятся в runtime.
Background и `npcDisplay` выбирает открываемый Frame.

## Видимость, доступность и расходы

| Поле               | Назначение                     | Результат невыполнения  |
| ------------------ | ------------------------------ | ----------------------- |
| `conditions`       | Условия появления              | Скрыть Action           |
| `appearanceChance` | Дневной шанс появления         | Скрыть Action           |
| `requirements`     | Требования выполнения          | Disabled                |
| `cost`             | Обязательные расходы попытки   | Disabled при нехватке   |
| `executionLimit`   | `perDay` и/или `total` попыток | Disabled при исчерпании |

Например, неизвестное предложение, зависящее от отношений с барменом, скрывается
через conditions. Известная цель «победить десять рейдеров» проверяется через
requirements: кнопку сдачи видно заранее. Десять предметов для передачи задаются
в `cost.items`, а предмет, который достаточно иметь, — условием `item`.

| Condition                  | Что проверяет                                |
| -------------------------- | -------------------------------------------- |
| `stat` / `skill`           | Характеристику / навык протагониста          |
| `item`                     | Наличие нужного количества предмета          |
| `defeated`                 | Общий счётчик побед либо прирост от baseline |
| `affection` / `reputation` | Личное отношение NPC / репутацию у фракции   |
| `timesMet`                 | Число встреч с указанным NPC                 |
| `regionLevel`              | Итоговый локальный уровень региона           |
| `questVar` / `questStatus` | Переменную / статус квеста                   |
| `groupAlerted` / `groupReaction` / `groupIgnoringPlayer` | [Состояние текущей мобильной группы относительно игрока](region-encounters.md#выбор-сцены-встречи) |

Массивы условий работают как AND. Числовые `min`/`max` включительны, `exact`
проверяет равенство. `questVar` использует `equals` либо `notEquals`;
отсутствующая переменная сравнивается как `undefined`. `questStatus` проверяет статус.
Числовое условие задаёт хотя бы одну границу: `exact` используется самостоятельно,
а для пары `min`/`max` требуется `min <= max`.

`affection` без `npcId` адресует текущего NPC. `reputation` без `factionId`
адресует фракцию текущего NPC либо текущего POI. Явный ID переопределяет цель.
`regionLevel` проверяет итоговый уровень текущего POI.
`defeated.baselineFromVar` вычитает сохранённый квестовый baseline из общего числа побед.
Стадию собственного квеста повторять в conditions не требуется: её
[привязки](quest-system-design.md#привязки-и-индексы) уже определяют входные Actions.

Стоимость задаётся `money`, `items`, личной `stamina` протагониста и минутами
`time`. Расходуемый предмет описывай в `cost.items`; простое наличие — условием.
Строки `cost.items` с одинаковым `itemId` суммируются перед проверкой и списанием.
Один и тот же платёж задаётся одним cost. Для восстановления stamina используется
`modifyPartyStamina`; его цель — участники партии.
Стоимость расходуется при любой начатой попытке, включая провал check.
Награды и дополнительные последствия ветки остаются effects: плата за переговоры
может быть cost, а штраф за угрозу — `onFail.effects`.

Незаполненные optional-условия, расходы и лимиты означают свободное выполнение;
`appearanceChance` по умолчанию равен 1. Дневная память описана в
[runtime](interaction-runtime-state-design.md#память-исполнения).

## Checks и выбор результата

`chance` — вероятность `0..1`; `stat`/`skill` используют соответствующий roll service
и `difficulty`. Обе ветки check могут содержать взвешенные результаты.
У каждого варианта явно задаётся `weight`; из набора выбирается один вариант
пропорционально весу. Веса неотрицательны, их сумма положительна; нулевой вес
исключает вариант. Сумма не обязана равняться единице: веса 3 и 1 дают вероятности
75% и 25%. Независимые броски дневных effects — другой механизм.

`ActionNumber` задаёт число либо чистую функцию `ActionContext`. Это применяется
к стоимости, шансам, сложности и весам. Доступный контекст перечислен в типе;
гарантированный успех выражается `chance: 1`.
Функция использует переданный facade, не читает сырой store, не меняет мир
и не бросает случайность. Бросок выполняет executor через
[Rng](../../src/systems/rolls/rng.ts). Check по умолчанию выполняет протагонист.

`appearanceChance` определяет, появится ли возможность в этот день;
`check.chance` — удастся ли конкретная попытка. Например, кнопка побега из
encounter может появляться случайно либо быть постоянной с проверкой успешного
побега. Это разные правила контента, даже если обе вероятности зависят от threat.

## Transitions и цели effects

| Transition      | Назначение                                                    |
| --------------- | ------------------------------------------------------------- |
| `frame`         | Открыть внутренний Frame по его ID в текущем контексте        |
| `root`          | Вернуться в root текущего контекста                           |
| `currentPoi`    | Завершить NPC-контекст и открыть root текущего POI без travel |
| `parentPoi`     | Перейти к родителю текущего POI                               |
| `poi`           | Сделать один обычный шаг к указанному `poiId`                 |
| `relocateToPoi` | Перенести отряд на любое расстояние в конкретный POI на игровой карте |
| `enterRegion` | Открыть карту назначения `cellId` и поставить партию у въезда `entry` |
| `trade`         | Открыть торговую модалку в текущем Frame                      |
| `combat`        | Точка интеграции [боевого сценария](ideas.md#interaction-и-изображения) |

Без transition действие остаётся в текущем Frame. Optional `transition.time`
подчиняется [контракту времени](interaction-runtime-state-design.md#время-перехода).
Из POI-контекста `currentPoi` также возвращает в его root; нового посещения
и обычного travel не происходит. Переходы `poi` и `parentPoi` используют обычный
маршрут и расходуют дорожную stamina. Для `relocateToPoi` и `enterRegion` автор задаёт цену в `cost`
самого Action. При новом входе действуют [правила доступа к POI](tension-force-exit-and-poi-entry.md#вход-в-poi).

Для `enterRegion` используйте ту же константу [точки въезда](region-map-concept.md#переход-между-регионами),
что и в `exits` карты назначения. Например, `{ type: 'enterRegion', cellId: '0-0', entry: VALLEY_SOUTH_GATE }`
переносит партию к южному въезду в долину. При обычном возврате из POI через
`parentPoi` партия сохраняет точку контакта.

Quest effects указывают `questId` явно. Структурные effects с `poiId` принимают
конкретный ID или `$currentPoi`; `markCurrentPoiForRemoval` адресует текущий POI.
Блокировка входа по явному ID пропускается, если этот POI уже удалён из мира.
`modifyTension` адресует текущего NPC; inventory effects — инвентарь протагониста.
[Каталог эффектов](../../src/types/gameEffect.types.ts) сгруппирован по областям игры.
Action и Interceptor используют `Effect`. Эффекты выполняются в порядке списка.
[Изменение параметра региона](RegionParameters.md#изменение-региона) адресует
корневую клетку текущего POI.
Эффект [`startGroupBattle`](region-encounters.md#защитники-при-нападении-игрока)
фиксирует состав обороны при нападении на группу или статичный POI на карте.
`groupReprieve` даёт передышку мобильным участникам встречи.
`noticePlayer` и `setGroupReaction` с `poiId: '$currentPoi'` работают только
во встрече с мобильной группой по [региональному контракту](region-encounters.md#выбор-сцены-встречи).
Необязательный `memoryMinutes` у `setGroupReaction` задаёт срок в минутах по
[правилам договорённостей](region-encounters.md#задержка-повторной-атаки).
Эффекты встречи недопустимы в квестовом таймере.
Для [`onDayPass`](world-time.md#дневные-правила-poi) текущий POI — владелец
правила. [Квестовый таймер](quest-system-design.md#таймеры) использует
`QuestTimerEffect` без контекста сцены. Для блокировки входа ему нужен явный `poiId`.
Narrative результата использует [блоки Frame](frame-initial-data-design.md#narrative),
а момент чтения относительно effects и transition задаёт runtime.

## Пример

```ts
askForHelp: {
  label: 'Ask for help',
  category: 'dialogue',
  cost: { stamina: 2 },
  check: {
    type: 'chance',
    chance: ({ effectiveRelation = 0 }) => effectiveRelation >= 20 ? 1 : 0.4,
    onSuccess: { narrative: [{ speakerId: '$npc', text: 'I can help.' }] },
    onFail: { narrative: [{ speakerId: '$npc', text: 'Not today.' }] },
  },
}
```
