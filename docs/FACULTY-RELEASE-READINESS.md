# MF09 — предрелизная проверка и оставшиеся условия

**Завершено05.11.2026§94:** основнойбот/domainработаютнаАлматы217.180.2.159;main/wwwA TTL300,publicHTTPS/index/assetsverified,automaticCaddycertsissued. SourceSelectelstopped/persistentmasked;testотдельноactive. Exactfreshdata/session/journalперенесены,unknownнеповторялись. Sheetsреплицируетсясlag3/pendingtrueна18:34UTC,неzero-lag. DNSзонаостаётсяSelectel. Детали — контракт§94 и [журналпереноса](RELEASE-2026-11-05.md). Native/finalMF09необъявлены100%. Ниже — историческиеподготовительные checkpoints.

Текущий checkpoint05.11.2026§90: владелец выбрал перенос основного бота в Алматы; Selectel только источник до freeze. Подготовлен [порядок переноса](MF09-PRODUCTION-CUTOVER.md). Protected offline current-source/обаreaders и merged80/60 прошли:23400/30000intents,2396receipts,31.49MB; source/durable records сохранены,sends0. Warning75% достигается в первом месяце. MF09 оценочно75%,9/10; native/actualLinux combinedruntime/operationalrollback/finalfreeze/Sheets/cutover ещё открыты. ProductionDNS/env/данные не переключались. Ниже§89/§88/§87 — исторические checkpoints.

Текущий checkpoint05.11.2026§89: владелец подтвердил native auto-refresh. UI/очистка faculty_task сообщений установлены только на стенд `46eff058f18a-rc-17f2f4d74075`;8 из10 известных уведомлений удалены,10sent ledger records сохранены. Проверки/source review/HTTPS hashes/Task preservation passed. MF09 оценочно70%,9/10; R1/R2/общийR3/полная native матрица/final открыты. Подробности — контракт§89 и MF09-TEST-STAND.md. Ниже§88 и§87 — исторические checkpoints.

05.11.2026, contract §88: first-pilot isolated capacity пакет100% — actual VPS80/60 full cycles+deadline/20400retained intents,300Tasks/2341receipts/18.88MB; new bound30000, warning75%, no eviction, full-cap atomic refusal/exact receipt replay, snapshot+real fsync journal passed. Candidate46eff058f18a-rc-70db0acad133 установлен только на стенд, Task data preserved. Domain/batches/actualHTTP/lint/build/source review/archive passed. MF09 оценочно70%,9/10; общий R3/merged source/longer horizon и R1/R2/native/final остаются открыты. Детали/границы — MF09-TEST-STAND.md; таймеры удалены владельцем, автоматически не создавать.

03.11.2026, contract §87: отдельный [реальный HTTPS/test bot стенд](MF09-TEST-STAND.md) запущен на созданном владельцем VPS. Владелец подтвердил полный iPhone participant→admin result/return/resubmit/accept цикл; persisted history/submission и5sent task notifications проверены независимо. Native finding stale second-account UI исправлен: targeted browser/source review прошли, test-only candidate установлен, нужно повторное native подтверждение auto-refresh. Actual Linux supervisor/paired-install rehearsal passed без host reboot/production restore. По согласованному owner forecast80/60 прежний2000delivery cap блокирует восьмой полный batch; R3 **не закрыт**, baseline RSS не заменяет месячную вместимость. MF09 оценочно60%,9/10 этапов, R1…R4 открыты; production migration и авто-resume не разрешены этим результатом.

03.11.2026: владелец отдельно поручил установить текущие Node/UI изменения без недописанного Java backend. Новый артефакт фактически установлен; [журнал выпуска](RELEASE-2026-11-03.md). Это новое разрешение и фактический выпуск не являются доказательством native/capacity acceptance и не закрывают автоматически перечисленные ниже MF09 gates. Прежний blocked candidate ниже остаётся историческим артефактом.

28.10.2026. Этот документ фиксирует проверенный локальный пакет, а не разрешение на установку. Production, его БД/сессии/env/бот/группы не менялись. Реальных сообщений не отправляли. MF09 остаётся открытым; MF00…08 завершены программно, план9/10 (90%).

## Фактический источник и совместимость

Read-only audit выполнен существующим `auditFacultySnapshot` над текущей завершённой journal записью прямо в памяти отдельного SSH/Node процесса. Рабочий server bundle не импортировался, writers/consumers не запускались; raw snapshot/PII на локальную машину не копировались. Проверены envelope format/revision/SHA256, повторное чтение неизменных bytes. Сохранены только агрегаты:

| Свойство | Измерение |
|---|---|
| Источник19:07UTC | revision206026,9274388bytes,20 retained journal records |
| SHA256 source envelope | `d568e3eeac2c424e581213218dc7f90cafd297d12982634b20f946400c50e629` |
| Users /faculties /tasks | 30 /5 /32 |
| Faculty users /specific tasks /legacy-all | 0 /0 /0; scope повторно проверен19:25UTC, revision206061 |
| Faculty module /workflow Tasks /managed access | Отсутствуют /0 /0 |
| Identity/ID дубли, invalid numeric bindings, неизвестные system roles | 0 в проверенном источнике; это не проверка владения аккаунтом |
| Missing assignment links | 7 в прежних non-faculty задачах,0 в faculty; не удалялись и не исправлялись |
| Registration /decision /faculty_task outbox | 0 /0 /0 |
| Весь outbox | 821:761sent,38failed,22unknown; unknown не означает «можно повторить» |
| Прежние task_reminder без v2 context | 2sent,0planned/retry/sending; контекст не восстанавливать догадкой |
| Idempotency /inbox | 24(23completed/1processing);4228inbox, всеcompleted. Сохранить существующие receipt/dedupe |

Артефакты: `output/mf09-production-inventory.json`, `mf09-production-scope-refinement.json`. Нулевой текущий faculty scope исключает необходимость массового переноса факультетских пользователей/задач в этом снимке. Это не разрешает autoapproval, перепривязку core людей или перенос по username/названию роли. Новые факультетские аккаунты появляются только через прежний явный admin initialization/registration/approval flow. До установки заново проверить источник после остановки writers: отчёт живой системы неизбежно имеет границу свежести.

Отдельный in-memory current reader probe revision206035 прошёл: Tasks полностью сохранены, effective identity/access совпадают,24receipts/821deliveries/4228inbox сохранены. Единственное различие raw User authority fields — добавление отсутствующей `telegramInviteVersion:0` у30 старых записей; оно выведено отдельно, а не спрятано как byte equality. Никаких source writes. Evidence: `output/mf09-production-reader-compatibility.json`.

Исходники **фактически работающего** release `3216e127482e-rc-6665a14112d5` прочитаны из его source map без исполнения: Sheets schema11, sanitizer не знает facultyModule/facultyWorkflow/invite revision. Evidence: `output/mf09-production-reader-inventory.json`. Этот bundle НЕ является совместимым rollback после первой записи schema14. Обратный запуск с новыми DB/journal/Sheets запрещён: нужен совместимый reader либо отдельно согласованное восстановление согласованной пары с полной reconciliation. Простое переключение старой ссылки release не принимается за rollback.

## Измеренная ёмкость

Существующие ограничения не повышались, sent/unknown/receipts не удалялись. Category ceilings: registration2000, decision2000, faculty_task2000; idempotency5000; module8MiB,500batches. В фактическом снимке новые faculty категории пусты, idempotency headroom4976. Это остаток на момент аудита, не прогноз.

`verify:faculty-release-capacity` проводит полный synthetic профиль через прежние bot registration/approval/domain/batch/review/strict storage:100 новых участников,5факультетов,2 роли у каждого,6 массовых поручений; каждая факультетская задача start→submit→return→resubmit→accept. Пересечение двух ролей не удваивает100 человек. Delivery completion моделируется отметкой sent; реальная скорость Telegram/сети этим тестом не измеряется.

| Результат профиля | Использовано /остаток |
|---|---|
| Registration replies | 600 /1400 |
| Решения | 100 /1900 |
| Faculty task intents | 1920 /80 |
| Receipts | 757 /4243 |
| Task /batch | 30 /6 |
| Serialized state /snapshot | 2628159bytes /88chunks; наибольшая snapshot cell40000UTF-16 units |

Седьмое назначение100 людям получает429 **до** публикации Task/batch/receipt/outbox, весь state остаётся прежним. Это сознательная проверка исчерпания, а не рекомендуемый эксплуатационный профиль:80 оставшихся notices не покрывают ещё один перенос срока всем100 участникам. Discussion/drafts/ошибки анкеты/страницы/отзывы/дополнительные переносы тоже расходуют ресурсы. К этому synthetic state добавится существующая core история; размер и память production не равны desktop измерению. `output/mf09-capacity-envelope.log` — evidence, не traffic approval. Для R3 нужен ожидаемый общий объём участников/поручений/повторов или согласованный меньший пилот; периода «в день» и автоматической retention здесь нет.

## Проверенная граница восстановления

Переиспользованы `prepareIdentityRestoreBundle` и прежний actual compiled session harness, нового restore/backup engine или production test endpoint нет. `output/mf09-paired-install-rehearsal.log` и итоговый core suite подтверждают в TEMP:

1. Неизменный источник → private prepared DB/пустой session registry/manifest с checksums и `approvedForRestore:false`; invitation revision повышена, working source не переписан.
2. Источник revision40 при известной41 блокирует preflight; устаревшие bindings/approvals/receipts не объявляются восстановленными.
3. Процесс остановлен. После DB rename и до session rename проверка **обоих** hashes отвергает неполную пару. Обе прежние половины возвращаются до нового запуска.
4. Полная пара устанавливается и проверяется, старое journal поколение остаётся отдельно. Реальный compiled server запускается с isolated новым journal path, прежний валидный cookie даёт401; свежий login получает сохранённый workflow/result. Повторный restart тем же compatible reader сохраняет Task и новую сессию. Telegram sends0.

Это operator/test preflight, **не встроенный runtime startup latch**. Не доказаны реальный PM2/boot автозапуск после power loss, согласованность с remote Sheets и безопасная установка на production. Исходный тест expiry уже очищал registry, поэтому для partial-pair negative fixture установлен действительно непустой валидный старый registry; пустая пара не была принята за отрицательное доказательство.

## Операторская последовательность — до отдельного разрешения не исполнять

1. Утвердить source revision/hash и смысл восстановления. Установить совместимый code reader и конечные DB/session/journal paths. Если источник отстаёт от последнего известного durable/Sheets state — остановиться для reconciliation, не поднимать номер ревизии «чтобы победить» другой источник.
2. Заблокировать все writers и автоматическое возобновление через supervisor/boot hooks на всё время операции. Один `pm2 stop` сам по себе не доказывает защиту от автозапуска после reboot. Проверить отсутствие второго polling/webhook consumer и любых фоновых/import writers. Реальную процедуру этого maintenance latch ещё нужно отрепетировать на изолированном стенде.
3. Сохранить исходную согласованную DB/session/journal/code/config пару в закрытом каталоге с hashes. Подготовить отдельный bundle существующим offline command, проверить manifest/source immutability/strict reader, новые invitation revisions и пустые sessions. `approvedForRestore:false` не менять в надежде получить автоматическое разрешение.
4. Сопоставить потерянные после snapshot регистрации, approvals/revocations, numeric bindings, membership versions, batches/results/drafts/discussion и actor+key receipts. Прежние callback/inbox/update/cycle references не пересоздавать по названиям или содержимому. Unknown delivery не повторять автоматически. Если итог неоднозначен — операция не продолжается.
5. Устанавливать DB и session файлы только при остановленных writers. Между двумя filesystem renames возможна неполная пара: не запускать приложение до совпадения обоих hashes. При любой ошибке вернуть **обе** исходные половины и старое journal поколение; повторно проверить hashes. Никакого запуска «пока только с новой DB».
6. Выбрать согласованное journal/remote поколение: старый более новый journal или ready Sheets может отменить выбранное восстановление при startup. Не удалять старые recovery записи ради запуска и не считать offline bundle решением этого конфликта. Фактический Sheets сейчас degraded; его reconciliation/восстановление репликации — отдельный открытый incident gate.
7. Снять maintenance latch только после paired/reader/source проверки. Проверить health/ready, current revision и отсутствие старых сессий/invites; открыть собственные и core scoped карточки. Sender/consumer и любые реальные тестовые сообщения включать только по отдельному согласованию и с контролем recipients/dedupe. Зафиксировать итоговый code+DB+session+journal manifest и границу разрешённого rollback.

Новый локальный `ecosystem.config.cjs` сохраняет уже согласованный владельцем recovery limit900M (фактический PM2:943718400bytes). Это исключает возврат candidate к500M при будущем reload. Production config/PM2/env не менялись. Этот лимит не является capacity benchmark или разрешением на reload.

## Проверки кандидата и безопасность зависимостей

В CI `verify:core` теперь включает готовые workflow/batch/query/calendar/storage/capacity/restore-preparation checks, а не только прежние faculty foundation suites. Полная core и browser smoke матрицы выполняются на изолированных данных. Calendar проверяется light/dark320/375/390/430/768/1024; native keyboard/safe area/реальный initData и переход из сообщения остаются внешней приёмкой.

Первый dependency audit обнаружил3high/1moderate. Минимальные совместимые patch updates, без новых зависимостей: body-parser1.20.8→1.20.9,qs6.16.0→6.16.2,undici6.29.0→6.29.1,vite6.4.3→6.4.5. Проверены [body-parser advisory](https://github.com/advisories/GHSA-27r3-jxmh-p828), [undici advisory](https://github.com/advisories/GHSA-2m5v-pch6-74hx) и [Vite/Windows advisory](https://github.com/advisories/GHSA-587h-7wmj-h5pm). Final npm audit:0 vulnerabilities. Это исправление **локального кандидата**, не production. Предварительный кандидат `46eff058f18a-rc-bf132dbbd96e` собран до этих patches и не предназначен для установки; новый candidate/проверки должны ссылаться на актуальные package-lock/dist.

Release packaging остаётся прежним Node/UI allowlist/checksum archive: без env/credentials/DB/session/Java/node_modules. Negative verifier отвергает6 повреждённых вариантов. Production-only install проверяется после extraction в TEMP **вне workspace**, с `npm ci --omit=dev`, отсутствующими tsx/vite/esbuild/typescript и очищенными NODE_PATH/NODE_OPTIONS: workspace dev dependencies не могут скрыть сломанный runtime import. Readiness fault fixture проверяет live200/ready503, а не заявляет здоровую реальную Sheets репликацию.

Актуальный **локальный, заблокированный для выпуска** кандидат: `46eff058f18a-rc-c9e4d7777f95`,19entries, archive SHA256 `b21278850b81c12a2c018d57a61f63d46c77879e1e46387a96443900065007ec`. Metadata/checksums/6negative variants — `output/mf09-candidate.json`, `mf09-candidate-verify.log`, `mf09-candidate-negative.log`. Вне workspace установлены86production packages, dev tools отсутствуют; actual extracted binary прошёл readiness smoke: `output/mf09-production-install.json`/`.log`. Это engineering artifact, не RC-ready или разрешение deploy.

После четырёх dependency patches полные `output/mf09-final-core-after-security.log` и `mf09-final-ui-after-security.log` passed (23browser cases, включая все6 calendar widths). Раньше пройденный core и sequential UI не подставлялись вместо проверки новых packages. Первый ошибочно параллельный build/UI запуск получил HTTP navigation failure и не был засчитан; последующие passes шли после завершённой сборки. `output/mf09-package-lint.log`, `mf09-release-boundary.log`, `mf09-docs.log`, `mf09-dependency-controls.log` passed. Source reviewer дал явный положительный verdict локального пакета без blockers и без edits/tests/build; окончание финального UI подтвердил main по завершённому логу. Полный source verdict не означает приёмку внешних R1…R4.

## Условия завершения MF09

| Gate | Что уже есть | Что остаётся |
|---|---|---|
| R1 | Actual aggregate source/reader inventory; текущих faculty migration объектов0 | Утверждённая final source/нулевой перенос и повторная сверка перед первой записью |
| R2 | Полный isolated stopped pair→failure/rollback→compiled restart сценарий | Реальный supervisor/boot maintenance latch, paired installation/remote journal/Sheets reconciliation, compatible rollback reader |
| R3 | Actual occupancy и measured synthetic end-to-end envelope/429 no partial commit | Утверждённый ожидаемый объём/запас либо согласованная retention/dedupe процедура; runtime resource check на стенде |
| R4 | Full isolated auth/bot/HTTP/browser matrix и Node-only candidate checks | Отдельный test bot/HTTPS стенд, iOS/Android/Desktop native приёмка с владельцем/тестерами, final exact candidate/rollback signoff |

Ни один реальный gate не закрывается synthetic тестами или подготовленным архивом. Для следующего шага нужны решение о test stand/тестовых аккаунтах и ожидаемый объём. Рабочий бот для такой проверки не перенастраивается. До этих данных release запрещён, а не «разрешён с предупреждением».
