# Деплой и эксплуатация

03.11.2026 по прямой команде владельца установлен Node/UI `46eff058f18a-rc-94858d2fb294`, без Java/PostgreSQL: [фактический выпуск и оставшиеся сетевые ограничения](RELEASE-2026-11-03.md). Репликация большого снимка восстановлена порционной записью; доступ к Telegram API остаётся отдельным сетевым инцидентом.

## Production

```text
Telegram / browser → https://megaorgiabot.ru → Caddy → 127.0.0.1:3000 → PM2 `megabot`
```

- хостинг: Selectel VDS, Ubuntu 24.04 LTS;
- сервер: `139.100.235.189`, 1 vCPU, 2 GB RAM, 25 GB NVMe;
- проект: `/opt/megabot`;
- процесс: PM2, один экземпляр, `dist/server.cjs`;
- домен и `www`: DNS Selectel, TLS выдаёт Caddy;
- репозиторий: `itmomegabattle/MegaBot`, ветка `master`.

Конфигурация reverse proxy находится в `/etc/caddy/Caddyfile`; целевой внешний доступ — `22`, `80`, `443`, а порт `3000` предназначен только для Caddy. Код слушает `0.0.0.0`, поэтому изоляция зависит от firewall. Параметры сервера приведены из прежней настройки; в повторном аудите 21.09.2026 firewall, доступность production и реальные бэкапы не проверялись.

## Штатный выпуск

Для ближайшего подготовленного Node/UI RC от 06.10.2026 использовать отдельную
инструкцию [NODE-UI-RELEASE.md](NODE-UI-RELEASE.md), а не описанный ниже старый
deploy script. Этот RC уже установлен по команде владельца 06.10.2026;
последующие изменения требуют отдельной команды на production-выпуск.

Перед push локально:

```bash
npm run lint
npm run verify:core
```

Добавить профильные проверки для затронутой области: `verify:avatar`, `verify:sheets`, `verify:database-sheets` или `verify:calendar`.

На сервере:

```bash
cd /opt/megabot
git pull --ff-only origin master
bash scripts/deploy-selectel.sh
```

Скрипт:

1. сохраняет `.env` в `/opt/megabot/backups`;
2. выполняет `npm ci`, lint и production build, пока старая версия работает;
3. получает проверенный снимок Google Sheets database;
4. останавливает единственного писателя;
5. повторно проверяет снимок и при необходимости восстанавливает pre-stop backup;
6. запускает PM2 с `APP_REVISION` текущего коммита;
7. проверяет `/api/health` и совпадение ревизии.

Не заменять этот процесс простым `pm2 restart`: остановка во время полноснимочной записи может оставить незавершённый снимок.

**Ограничения текущего выпуска:** build заменяет dist на месте; аварийный trap запускает новый bundle, а не предыдущий, поэтому это не гарантированный rollback (OPS-02). Приложение обрабатывает SIGTERM/SIGINT: перестаёт принимать mutations и до 10 секунд ждёт репликацию Sheets; подтверждённая локальная ревизия уже находится в recovery journal. Health и диагностика показывают состояние очередей и интеграций, но подтверждённая отправка Telegram всё равно не означает прочтение сообщения пользователем.

Для переноса Java применять только [B-10](../backend.md), после release gates и эксплуатационной части B-11. Штатный Node deploy не умеет мигрировать PostgreSQL, менять транспорт Telegram или возвращать данные из Java обратно в Sheets. Автоматически запускать его для Java-релиза нельзя.

## Зависимости и CI — локальное обновление 06.10.2026

`.nvmrc` закрепляет Node 22.23.1, `packageManager` — npm 10.9.8; engines
также допускает Node 24.18+. Установка — `npm ci` по lockfile. Vite, React/Tailwind
plugins и прочие build tools перенесены в devDependencies; `npm ci --omit=dev`
достаточен для запуска готового server.cjs, но не для сборки и admin TS scripts.
Vite загружается динамически только в dev-ветке: production больше не требует
build tool при старте. Отдельный smoke проверяет именно установку без devDependencies.

Аудит до обновления: 10 пакетов (1 critical, 5 high, 4 moderate).
После точечного обновления без `audit fix --force`: 0 advisories в полном дереве.
Runtime: Express 4.22.3, body-parser 1.20.8, qs 6.16.0, proxy-addr 2.0.8,
undici 6.29.0. Build: browserslist 4.29.3, baseline-browser-mapping 2.11.27,
PostCSS 8.5.29, nanoid 3.3.20, source-map-js 1.2.2. Major-линии сохранены.

Reachability: proxy-addr участвует в Express req.ip/rate limits, но текущий
`trust proxy=loopback` не является короткой mapped-IPv6 сетью из
[GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h).
Это анализ текущей конфигурации, не доказательство эксплуатации или её отсутствия.
Добавлена регрессия mapped subnet/loopback/поддельного X-Forwarded-For.
body-parser/qs принимают HTTP-ввод и не исключались из оценки как «только dev».
undici используется для ProxyAgent; WebSocket/retry interceptor/cookie API из
advisories в приложении не вызываются. Build-пакеты обрабатывают исходники проекта;
исправлены тоже, а не оставлены по предположению о недостижимости. Оставленных
advisories на дату проверки нет, значит список исключений/владельцев/сроков пуст.
Нулевой audit не доказывает отсутствие всех уязвимостей.

CI выполняет install/audit/lint/docs/dependency-controls/core и профильные mock
проверки, затем pinned Playwright CLI 0.1.22 и synthetic frontend smoke; последний
шаг переустанавливает только production dependencies и проверяет запуск/readiness.
JSON audit и browser artifacts сохраняются даже при ошибке. Java job выполняет Maven
verify/Testcontainers и сохраняет surefire reports. Доступ только contents:read,
secrets не нужны. CLI-обёртка
не доверяет одному exit code: требует явный passed:true от браузерного сценария.
TypeScript include/exclude исключает dist, runtime artifacts и локальные skills.
`scripts/playwright-ci.json` отключает Chromium sandbox только для синтетических
сценариев в изолированном CI-контейнере, не для приложения или пользовательского браузера.

Проверено локально: полный Node core, профильные mock-тесты и browser smoke
(24 проверки длительности + 210 адаптивных сценариев). Повторено после чистого
`npm ci` в Linux-контейнере Node 22.23.1/npm 10.9.8, без `.env`, токенов и БД;
lint проходит и после build. Отдельная чистая production-only установка прошла
dependency-controls/readiness. Логи: `output/debt02-clean-install.log`,
`output/debt02-runtime-install.log`, `output/debt02-core.log`,
`output/debt02-ui.log`; JSON audit и browser results — в `output/debt02-clean/`.
Полный `backend/mvnw.cmd --batch-mode verify` на JDK 21 также прошёл:
462 tests, 0 failures/errors/skipped, включая process crash/recovery с временной
PostgreSQL. Лог — `backend/target/debt02-java-verify.log`. Локально Maven нужно
запускать с JDK 21: системный `java` может указывать на старую Java 8.

Эти изменения локальные: production остаётся на ранее установленном RC и старом
lockfile, патчи зависимостей туда ещё не переносились. Фактический GitHub Actions
run проверяется после следующего push, не подменяется локальным прогоном.

## Проверка после выпуска (команды)

```bash
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS http://127.0.0.1:3000/api/health/live
curl -fsS http://127.0.0.1:3000/api/health/ready
curl -fsS https://megaorgiabot.ru/api/health
pm2 status megabot
pm2 logs megabot --lines 50 --nostream
npm run db:sheets:status
npm run calendar:check
```

Обе health-точки должны вернуть текущий commit SHA и состояние persistence. Для Sheets дождаться `pendingReplication=false` и равенства `durableRevision`/`replicatedRevision`; при недоступной Sheets сервис может работать из durable journal, но это должно быть явно видно. В логах учитывать timestamp: старые ошибки PM2 не означают ошибку нового выпуска.

После изменения Sheets выполнить:

```bash
npm run sheets:mapping
npm run sheets:roundtrip-test
```

После изменения Calendar:

```bash
npm run calendar:sync
```

Ручной smoke test выполняется на тестовой сущности и включает открытие Mini App из Telegram, сохранение целевого действия и проверку побочного уведомления. Не создавать тестовую массовую рассылку в production без необходимости.

`/api/health/live` используется для liveness и отвечает, пока жив процесс. `/api/health/ready` и совместимый `/api/health` возвращают `503`, если сервис завершает работу или durable-запись не гарантирована. `degraded` при `200` означает, что подтверждённые ревизии сохраняются локально, но Sheets replication отстаёт. Подробности доступны только администратору в «Команда → Состояние сервиса»; там видны очереди, возраст ожидания, последние успехи и очищенные ошибки. При обращении в логи передавать `X-Request-ID`; mutation дополнительно получает `X-Operation-ID`, а доставка связывается по `deliveryId`.

Проблемы Telegram-доставки проверяются администратором в разделе «Команда → Доставка сообщений». `retry` выполняется автоматически не раньше `availableAt`; `failed` и `unknown` требуют осознанного выбора и ручного повтора. Для `unknown` сначала проверить чат получателя: запрос мог быть принят Telegram до сетевого таймаута. Не повторять всю рассылку ради одного адресата. Перегрузка очереди показывается в Mini App; журнал не обрезает старые незавершённые записи.

Входящие updates сохраняются в `settings.telegramInbox` до webhook-ответа или повышения polling offset. После аварийного перезапуска worker автоматически продолжает `received/retry` и записи с истёкшим lease; завершённый `update_id` повторно не исполняется. При диагностике проверить рост inbox, `status`, `attempts`, `availableAt`, `leasedUntil` и `lastError`. Не удалять незавершённые записи вручную: восстановление и многопроцессная транзакционная реализация окончательно закрепляются в B-08.

## Переменные окружения

Файл: `/opt/megabot/.env`, права доступа должны быть ограничены. Основные группы:

```env
PORT=3000
TELEGRAM_BOT_TOKEN=...
TELEGRAM_API_BASE=https://api.telegram.org
TELEGRAM_UPDATE_MODE=polling
# TELEGRAM_WEBHOOK_SECRET=... # только для mode=webhook, отдельный случайный секрет
SESSION_SECRET=... # отдельный случайный секрет не короче 32 символов
SESSION_FILE=/opt/megabot/sessions.json
WEBAPP_URL=https://megaorgiabot.ru
ADMIN_TELEGRAM_IDS=...
ALLOW_LOCAL_PREVIEW=false

# Необязательно: значения ниже показаны как production defaults
AUTH_RATE_LIMIT_WINDOW_MS=300000
AUTH_RATE_LIMIT_IP_MAX=30
AUTH_RATE_LIMIT_USER_MAX=10
BROADCAST_RATE_LIMIT_WINDOW_MS=600000
BROADCAST_RATE_LIMIT_MAX=10
BROADCAST_VOLUME_WINDOW_MS=3600000
BROADCAST_VOLUME_MAX_RECIPIENTS=500

GOOGLE_SERVICE_ACCOUNT_FILE=/opt/megabot/secrets/google-service-account.json
GOOGLE_SHEETS_DATABASE_SPREADSHEET_ID=...
GOOGLE_SHEETS_DATABASE_ENABLED=true
DATABASE_RECOVERY_DIR=/opt/megabot/recovery
DATABASE_RECOVERY_RETENTION=20

GOOGLE_SHEETS_SPREADSHEET_ID=...
GOOGLE_SHEETS_WEBHOOK_SECRET=...
GOOGLE_SHEETS_PRIMARY_SHEET_ID=1910422522
GOOGLE_SHEETS_PRIMARY_SHEET_TITLE=ОСНОВА
GOOGLE_SHEETS_TEMPLATE_SHEET_TITLE=ШАБЛОН НЕДЕЛИ

GOOGLE_CALENDAR_ID=...
GOOGLE_CALENDAR_ENABLED=true
GOOGLE_CALENDAR_TIME_ZONE=Europe/Moscow

BIRTHDAY_PAYMENT_PHONE=89105408050
BIRTHDAY_PAYMENT_BANK=Сбер
BIRTHDAY_GIFT_MAX_AMOUNT=400
BIRTHDAY_REMINDER_HOUR=12
# BACKGROUND_SCHEDULERS_ENABLED=true # default; false только для изолированного maintenance/test
```

`TELEGRAM_UPDATE_MODE` принимает ровно `polling`, `webhook` или `disabled`; одновременно работает только один транспорт. По умолчанию используется `polling`. Старый `DISABLE_TELEGRAM_POLLING=true` без нового параметра совместим с режимом `disabled`. Один токен нельзя одновременно получать двумя polling-процессами: Telegram вернёт `409 Conflict`.

`TELEGRAM_INBOX_POLL_INTERVAL_MS` задаёт период фоновой проверки durable inbox, по умолчанию 1000 мс и не менее 250 мс. Этот worker запускается независимо от `BACKGROUND_SCHEDULERS_ENABLED`, потому что отвечает за уже принятые Telegram updates.

`SESSION_SECRET` обязателен в production, не может совпадать с Telegram bot token и используется только для подписи непрозрачной session cookie. Реестр с правами `600` хранит только SHA-256 hash токена в `SESSION_FILE`; повторный вход отзывает прежнюю сессию пользователя, logout и деактивация пользователя удаляют её из реестра. Переход со старой cookie-схемы намеренно аннулирует все ранее выданные сессии: после выпуска пользователи должны заново открыть Mini App из Telegram.

`ALLOW_LOCAL_PREVIEW=true` разрешён только для локальной разработки: production-процесс с таким значением не запускается. Вход ограничен одновременно по IP и Telegram ID, рассылки — по actor, числу команд и суммарному числу получателей. При превышении API отвечает `429`, передаёт `Retry-After` и `retryAfterSeconds`; лимиты текущего Node-процесса намеренно являются временной защитой до переноса в общее хранилище.

`DATABASE_RECOVERY_DIR` обязателен для предсказуемой production-эксплуатации: это каталог на постоянном диске, доступный только пользователю процесса. По умолчанию используется `<DB_FILE>.recovery`, но production не должен размещать его во временной файловой системе. `DATABASE_RECOVERY_RETENTION` задаёт число неизменяемых ревизий, минимум фактически равен 2. Каталог нужно включить во внешнее резервное копирование вместе с `.env` и runtime-файлами.

Реестр `settings.idempotencyRecords` является частью основной БД и recovery snapshot. Он не очищается молча: при достижении 5000 уникальных ключей новые защищённые операции получают `503`, чтобы не потерять дедупликацию. До релиза необходимо мониторить размер реестра; перенос в PostgreSQL заменит этот временный предел политикой retention и уникальным индексом `(actor_id, key)`.

### Факультетский пилот: журнал доставки и запас

MF09 candidate05.11.2026 предусматривает retained limit30000 для `faculty_task`: учитываются также sent/failed/unknown/cancelled/expired. История не удаляется по возрасту, sent не пересылаются для освобождения места, unknown не объявляются доставленными и не повторяются автоматически. Прочие категории сохраняют свои прежние лимиты. Предел не является лимитом Telegram requests/секунду.

Проверяемый горизонт — первые30дней:80участников,60массовых поручений всем пяти факультетам, полный возврат/повторная сдача/приёмка и один перенос срока каждой задачи. Это20400intents/300Tasks/2341receipts, ещё9600faculty_task slots и2659receipt slots в изолированном сценарии. Production core данные/прочие receipts уменьшают общий запас: перед реальным переносом нужны актуальный merged-source audit и проверка других категорий. Сроки хранения/автоудаление этим пакетом не утверждаются.

В existing admin diagnostics `/api/admin/diagnostics` поле `queues.notificationDelivery.facultyTaskCapacity` содержит used/limit/remaining/warning. На75% (22500records) existing сервисная панель показывает предупреждение и diagnostics становится degraded. Это запросная диагностика; независимые автоматические оповещения из backend B11 ещё не настроены. Проверять запас при ежедневном контроле пилота и перед новой массовой серией. При предупреждении не запускать серию, которая не помещается; сохранить журнал и пересмотреть горизонт/объём/согласованную retention, не удалять записи вручную. Capacity error атомарно оставляет задачу/пакет/receipt/outbox неизменными; exact old-key replay остаётся возможным.

После30дней не считать данный профиль обещанием бесконечной работы: повторно оценить фактический рост всех категорий, taskBatches, module bytes, idempotency и recovery disk reserve. Общий MF09/R3 signoff требует измерений на VPS/совмещённом источнике, а не только числа30000. Новая политика устанавливается в production только с отдельным release разрешением владельца.

Часовой пояс продукта фиксирован как `Europe/Moscow`; TZ операционной системы не меняет смысл пользовательских дат. При этом точность instant зависит от системных часов. На VDS должен быть включён NTP/chrony: перед выпуском проверить `timedatectl status` и `chronyc tracking` (либо состояние используемого NTP-клиента). Значительное рассогласование часов является причиной остановить выпуск отложенных рассылок.

Все cookie-auth mutations в production требуют `Origin`, совпадающий с текущим host или origin из `WEBAPP_URL`. Запросы без Origin и с чужого origin получают 403. Ответы UI содержат CSP с локальными ресурсами и официальным `https://telegram.org` SDK; `frame-ancestors` разрешает Telegram Web. После production-выпуска проверить открытие Mini App в Telegram Desktop, Web, Android и iOS до расширения CSP.

Изменения задач используют optimistic version: клиент передаёт полученную `task.version`, stale-правка получает `409` и должна повторяться только после обновления состояния. Создание, редактирование, смена статуса и фоновые task reminders сохраняются до обращения к Telegram. `npm run verify:core` включает конкурентный сценарий с 20 созданиями, конфликтом версии и одновременной рассылкой.

В режиме `webhook` обязателен независимый `TELEGRAM_WEBHOOK_SECRET`; входящие запросы без заголовка `X-Telegram-Bot-Api-Secret-Token` не обрабатываются. Публичного HTTP-маршрута настройки webhook нет. Управление выполняется вручную из доверенного окружения:

```bash
npm run telegram:webhook:info
npm run telegram:webhook:set
npm run telegram:webhook:delete
```

Перед `telegram:webhook:set` установить `WEBAPP_URL` и `TELEGRAM_WEBHOOK_SECRET`, затем переключить приложение на `TELEGRAM_UPDATE_MODE=webhook`. Для возврата к polling сначала удалить webhook и убедиться, что запущен единственный consumer.

Токен, `initData`, оба webhook secret и JSON-ключ нельзя печатать в логах, коммитить или передавать в чат. Ключ сервисного аккаунта хранится в `/opt/megabot/secrets/google-service-account.json` с правами `600`.

Публичные идентификаторы текущих интеграций:

- пользовательская таблица доступности: `16sbBKwmrUm2b6n7nZG2UYyjBk-8IkUaGJqEd-nQwtWo`;
- закрытая таблица основной базы: `1R1MtYJfEuGNw0JI_laNmRk_Un7wIQwxt0xRYTp3mih4`;
- календарь: `b8ce7f1ecee245cd75d151392661008b9bd79fe498ee412692ad7ac9848b91e0@group.calendar.google.com`;
- сервисный аккаунт: `tg-megabot-sheets@tg-megabot.iam.gserviceaccount.com`.

Сервисному аккаунту нужны права редактора обеих таблиц и право Google Calendar `Make changes to events`. Публичный доступ к базе и календарю не требуется.

## Google Sheets: обслуживание

```bash
npm run sheets:list
npm run sheets:mapping
npm run sheets:backup
npm run sheets:prepare
npm run sheets:roundtrip-test
```

- `sheets:backup` заменяет единственную резервную вкладку `РЕЗЕРВ ОСНОВА`;
- `sheets:prepare` перестраивает даты, активные дни и часы только при изменении layout и восстанавливает checkbox validation;
- `sheets:migrate` нужен для первого перехода со старых недельных вкладок;
- `sheets:template` идемпотентно создаёт `ШАБЛОН НЕДЕЛИ` без использования его как рабочего источника.

Apps Script устанавливается в пользовательской таблице:

1. `Расширения` → `Apps Script`;
2. перенести `scripts/google-sheets-apps-script.gs` в `Code.gs`;
3. выполнить `setMegaBotWebhookSecret`;
4. выполнить `installMegaBotTrigger` и подтвердить разрешения;
5. убедиться, что установлен триггер `sendMegaBotEdit` «При изменении».

## Основная база и восстановление

Успешный mutation означает, что его ревизия уже записана и синхронизирована на диск в `DATABASE_RECOVERY_DIR`; это не обещание, что Google Sheets успела обновиться. В `/api/health`:

- `durableRevision` — последняя подтверждённая приложением ревизия;
- `replicatedRevision` — последняя успешно записанная в Sheets ревизия;
- `pendingReplication` — есть ожидающая или выполняющаяся выгрузка.

После перезапуска приложение сравнивает проверенный локальный journal с согласованным Sheets snapshot и выбирает более новую ревизию. Повреждённая последняя запись журнала пропускается в пользу предыдущей с корректной checksum. Не удалять каталог recovery до проверки, что Sheets имеет ту же или более новую ревизию.

Настройки в листе `settings` записываются частями: повторяющийся `key`, `value_json`, `chunk_index`; каждая часть не превышает 30000 UTF-16 символов и не разрывает Unicode-пары. Чтение поддерживает прежнюю единственную строку без индекса и новый формат; основной snapshot текущего исходного кода — schema14 (production обновляется только отдельно). Перед любыми изменениями Google Sheets проверяется размер всех экспортируемых ячеек: поле >50000 вызывает диагностическую ошибку с листом/координатой без раскрытия содержимого, до initialize/meta/clear. Данные не обрезаются. Это предотвращает очистку при известном нарушении лимита, но не делает сетевой clear/write атомарным: при сетевых сбоях по-прежнему обязательны durable journal, повтор и контроль `sync_state=ready`.

Проверка и ручная копия:

```bash
npm run db:sheets:check
npm run db:sheets:status
npm run db:sheets:backup
```

Следующий исторический образец относится к legacy схеме, только при остановленном боте. **Для schema14/faculty данных его недостаточно и исполнять его как готовый runbook нельзя**: обязательны [MF09 paired/source/reader/reconciliation gates](FACULTY-RELEASE-READINESS.md).

```bash
pm2 stop megabot
npm run db:sheets:restore -- /opt/megabot/backups/google-sheets-database-TIMESTAMP.json --confirm
pm2 startOrReload ecosystem.config.cjs --update-env
pm2 save
```

Чистый запуск сезона сохраняет команду, Telegram-привязки, роли, факультеты, компетенции и настройки, но удаляет операционные мероприятия, встречи, задачи, слоты, сообщения и audit log. Это разрушительная операция, допустимая только после отдельной подтверждённой резервной копии:

```bash
pm2 stop megabot
npm run db:sheets:reset -- --confirm
bash scripts/deploy-selectel.sh
```

## Диагностика

```bash
systemctl status caddy
systemctl status pm2-root
pm2 status
df -h
free -h
ufw status
curl -I https://megaorgiabot.ru
```

Типовые случаи:

- `409` от Telegram — второй процесс использует тот же polling-токен;
- временный `500/503` Google — не сбрасывать данные, дождаться очереди повтора и проверить согласованный snapshot;
- health сообщает старую ревизию — production bundle не обновлён или PM2 запущен без `--update-env`;
- новая Mini App не видна — проверить hash файла в `dist/assets`, HTML с `no-store` и параметр версии в Telegram Web App URL;
- `user not found` / `user is deactivated` при настройке menu button относится к старой Telegram-привязке конкретного пользователя, а не к остановке всего бота.

Перед выпуском schema13 нужен совместимый reader: user rows содержат hash, expiry и revision личного Telegram-приглашения. Сырые ссылки не хранить в журналах/экспортах. Восстановление старой резервной копии может вернуть использованное приглашение: процедура отзыва приглашений и сессий после restore должна быть отрепетирована до production. Этот gate пока не закрыт; старый writer не запускать поверх новых данных.

Изолированная репетиция подготовки identity реализована в `src/identityRestore.ts` и проверках `verify-telegram-identity.ts`/`verify-session-auth.mjs`: clone backup без hash/expiry приглашений с повышенной revision и пустой session registry. Старый bearer invite и прежний подписанный cookie после такой подготовки не принимаются. Это ещё не эксплуатационная команда: helper не подключён к `db:sheets:restore`, который сам не отзывает эти артефакты. Для schema13 прежнюю последовательность restore→restart выше нельзя считать готовым безопасным runbook. До реального restore нужны согласованный останов всех writers/сохранение исходных файлов, подготовка и проверка обеих записей, совместимый reader, разбор inbox/outbox/journal и контроль восстановленных допусков. Не подменять session registry старой копией после отзыва. Production rehearsal этим локальным тестом не заявляется.

Для подготовки **отдельного offline артефакта**, без запуска восстановления, доступна `npm run db:restore:prepare-offline -- <локальная-копия-backup.json> <новый-каталог>`. Команда не загружает env/credentials, не обращается в сеть, не выбирает рабочие DB/session paths и ничего туда не устанавливает. Она создаёт новый каталог с `database.json`, пустым `sessions.json` и `manifest.json` (hash исходника/двух файлов, число отозванных приглашений и `approvedForRestore:false`). Existing output не перезаписывается, исходник проверяется на неизменность. При ошибке записи staging очищается; подготовка каталога не равна атомарной установке двух runtime файлов и не заменяет gates выше. Использовать доверенный локальный filesystem и эксклюзивно выбранный новый output; защита от враждебной подмены путей другим локальным процессом не заявлена. Каталог содержит те же персональные данные, что backup: права доступа к нему должны быть ограничены как к backup. Некорректный UTF-8 отвергается без подстановки символов; одиночный начальный UTF-8 BOM допустим.

### Сообщения о факультетских задачах: очистка чата

Test candidate05.11§89 удаляет известные sent faculty_task messageID при утрате актуальности и в47h, не удаляя ledger. Существующий10s worker выполняет cleanup после sends, до50 кандидатов заflush. При429/transport/5xx сохраняется telegramDeleteRetryAt;403/400 refusal — telegramDeleteAbandonedAt,48h — window_closed. Telegram message-not-found считается idempotent success. telegramDeletedAt означает успешный APIответ/уже отсутствующее сообщение. Unknown/noID не угадывать и не retry отправку автоматически. После48h бот обычно уже не может удалить сообщение: остаётся ручная очистка в Telegram; не обещать hard SLA при outage/backlog. Эти поля сохраняются sanitizer/snapshot/journal; status sent остаётся в capacity/dedupe/history. Production не обновлён этим пакетом.

### Перенос на Алматы: актуальное решение05.11§90

Основной бот переносится на217.180.2.159; Selectel не является будущим рабочим сервером и не включается автоматически при rollback. Порядок и границы — [MF09-PRODUCTION-CUTOVER.md](MF09-PRODUCTION-CUTOVER.md). Все production действия требуют отдельной команды; test unit/env/data остаются отдельными. Свежий mergedmonth envelope с реальными activecoreadmins дал23400tasknotices/2396общихreceipts/31.49MB,6600taskslots. Это78%и ужевыше75%warning, а не прежние isolated20400. Контролироватьзапасежедневно/передсерией и согласовать следующийгоризонт доwarning; cleanupTelegram не уменьшает ledger. Windowsdomain/snapshot/journal passed не закрывает LinuxwholeVM/runtime acceptance.

### Переключение входящей очереди Telegram на SQLite

Остановите экземпляр бота и сделайте резервную копию текущей базы, recovery journal и конфигурации. Для одного экземпляра используйте один отдельный файл SQLite на постоянном локальном диске. С сохранённой конфигурацией экземпляра укажите новый абсолютный `TELEGRAM_INBOX_SQLITE_PATH` и однократно запустите новый сервер с `TELEGRAM_INBOX_SQLITE_IMPORT_ONLY=true`. После успешного выхода снимите флаг импорта и запустите сервис. База хранит идентификатор очереди и при запуске проверяет, что открыт нужный файл. Храните согласованные резервные копии SQLite и основной базы. Для активного файла SQLite используйте SQLite Backup API либо копируйте файл после остановки процесса и завершения WAL.

Для возврата к JSON остановите сервис и запустите **ту же версию кода** с активным путём SQLite и `TELEGRAM_INBOX_SQLITE_EXPORT_ONLY=true`. Дождитесь кода выхода 0 и проверьте запись новой durable revision. Затем снимите флаг экспорта и удалите переменную пути из конфигурации запуска. Сохраните исходный файл SQLite как часть резервной копии. При повторном переключении используйте новый путь. Прямой откат на версию, которая не понимает SQLite, допустим только после экспорта очереди обратно в JSON.
