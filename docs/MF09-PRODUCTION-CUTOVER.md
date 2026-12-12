# MF09: предрелизная подготовка и порядок будущего переключения

**Завершено05.11.2026§94:** основнойбот/domainработаютнаАлматы217.180.2.159;main/wwwA TTL300,publicHTTPS/index/assetsverified,automaticCaddycertsissued. SourceSelectelstopped/persistentmasked;testотдельноactive. Exactfreshdata/session/journalперенесены,unknownнеповторялись. Sheetsреплицируетсясlag3/pendingtrueна18:34UTC,неzero-lag. DNSзонаостаётсяSelectel. Детали — контракт§94 и [журналпереноса](RELEASE-2026-11-05.md). Native/finalMF09необъявлены100%. Ниже — историческиеподготовительные checkpoints.

**Resume§93:** mainbotactiveнаАлматы,sourceSelectelstopped/masked,testactive. Применёнmain-onlynativeIPv4режим иcontrolledrestartбезоткатаDB;Sheetsпродвигается,lag4/pendingtrueна18:12UTC. Подтвержденыusers/tasks/55receipts/156unknown. MainA/wwwAпокаold139.100.235.189;владелецдолженпоменятьна217.180.2.159. Не повторятьdata transfer. ПослеDNSпроверитьpublicHTTPSиCaddyautocerts.

**Фактическое состояние §92:** основной process уже active/enabled наАлматы, freshstate230424 перенесён идалеепродвинулся; Selectelstopped/persistentmasked. Нельзя повторно устанавливать frozenDBповерхживогоАлматы. Ожидается manualсменаmain/wwwAна217.180.2.159 (пока139.100.235.189). ЗатемpublicTLS/автоматическоеуправлениеcerts/Sheetsfinalcheck. Testотдельноactive. Подробности иevidence — контракт§92.

**Актуальное разрешение §91:** владелец прямо поручил начать перенос. На Алматы productionокружение/credentials подготовлены отдельно, unit masked/не запущен. DB/session/journal/mainA пока прежние; DNSTTL300 попросили выставить вручную, подтверждение ожидается. Исторические оговорки ниже о необходимости отдельной команды исполнены этой прямой командой; новые вопросы о разрешении на уже согласованные шаги не нужны.

05.11.2026. Это подготовленный порядок, не разрешение на production deploy, остановку, перенос данных, замену credentials или отправку сообщений. До отдельной прямой команды владельца такие действия не выполняются. Автоматика удалена; не воссоздавать.

## Выбор места запуска

**Уточнение владельца05.11:** выбран сервер в Алматы217.180.2.159. На нём продолжается тестирование, затем на него переносится основной бот; Selectel больше не используется как рабочий сервер. Восстановление Telegram transport на Selectel исключено из плана. Само переключение домена/token/данных этой командой не разрешено.

Текущий источник — Selectel139.100.235.189, `/opt/megabot`, PM2 `megabot`, reader `46eff058f18a-rc-89b166a7dd72`. Последний candidate установлен только на217.180.2.159: test-only `46eff058f18a-rc-17f2f4d74075`. Main domain/token/данные на новом VPS не установлены.

Свежая05.11 read-only проверка: основной HTTPS ready200/degraded, запрос с Selectel к `api.telegram.org` не получил ответ за8s. Этот факт сохраняется как граница старого источника, исправлять его для нового запуска не требуется. Тестовый бот остаётся отдельным: нельзя превращать `/etc/megabot-test.env` или `megabot-test.service` в production.

Read-only DNS05.11: main A139.100.235.189, TTL3600s, NS a/b/c/d.ns.selectel.ru. Для короткого окна заранее, после разрешения на DNS изменения, снизить TTL до300s и дождаться истечения прежнего TTL. Переключить main A на217.180.2.159 только в согласованном окне. Проверить AAAA, Caddy/TLS, WebApp URL и public assets; существующий test vhost сохранить. Кэш старой записи может временно отправлять клиента на остановленный старый узел — он не должен принимать изменения. Для полного отказа от Selectel также нужен перенос DNS зоны на выбранный владельцем DNS сервис: экспорт всех записей, проверка zone/DNSSEC/регистратора, затем NS. Это отдельный контролируемый шаг после стабилизации приложения, не одновременно с переносом данных. DNS провайдер пока не выбран, записи сейчас не менялись.

## Согласованная точка источника

До операции заново инвентаризировать writers/consumer, живую и сохранённую PM2 конфигурацию и автозапуск. Read-only проверка05.11: `pm2-root.service` enabled/active, сохранённый dump содержит megabot. Поэтому один `pm2 stop megabot` не доказывает блокировку старта после reboot. Не маскировать общий PM2 service без проверки других приложений. На целевом systemd требуется persistent mask отдельного production unit, а не тестового.

После отдельного разрешения: подготовить контролируемое окно остановки writers и запрет автоматического возобновления, подтвердить отсутствие второго poller/webhook/background/import writer. Сохранить закрытые copies и hashes текущих code/config/DB-session-журналов. Source на Selectel в Sheets mode — последний подтверждённый immutable recovery envelope, не отсутствующий или устаревший `database.json`. После cutover старый узел остаётся остановленным; его повторное включение не является штатным rollback, поскольку владелец отказался от использования Selectel.

Реально прочитанная05.11 Sheets metadata: schema14; `writing`, remote/local lag2, затем1, причём remote revision продвинулась. Это доказательство работы репликации, не готовый restore snapshot. Перед переносом нужна завершённая `ready` запись: сверить revision/checksum/current local source и receipt/inbox/outbox, не поднимать искусственно revision и не удалять journal ради победы выбранного источника. Если Sheets не сходится с последним durable state — остановить переключение для reconciliation.

## Изоляция, данные и запуск

На Алматы заранее подготовить отдельные production service user, paths, env/session secret и supervisor unit; test DB/session/journal/credentials сохранить отдельно. Например отдельный production port3001 и Caddy main vhost, не существующий test port3000. Точные имена/paths фиксируются в manifest перед операцией. Domain/proxy/credentials меняются только в разрешённой операции. До установки данных production unit остаётся stopped/masked, production token/Google credentials не ставятся в тестовый процесс. Текущие test RSS~37MiB/peak49MiB и свободные~1.58GiB RAM/21GiB диска — только фактический baseline, не гарантия совместного пикового расхода. Лимиты обоих процессов и journal retention/disk проверяются отдельно; тестовый MemoryMax1200MiB не суммировать с будущим production budget как доказательство вместимости.

В manifest фиксировать раздельные paths, например `/opt/megabot-production/releases/<revision>`/`current`, `/var/lib/megabot-production/runtime`, `/etc/megabot-production.env`, `megabot-production.service`, user `megabot-production`. До cutover это только план: пути/unit/env сейчас не создаются. Telegram bot username/token остаются основными, test token не подставляется; менять токен без причины не требуется. При сохранении `https://megaorgiabot.ru` main WebApp URL остаётся прежним. Перенести значения groups/topics и Google integrations без пересоздания/переименования; credentials хранить закрыто. Не копировать PM2 автозапуск с Selectel: целевой supervisor — отдельный systemd unit.

Production runtime/credentials принадлежат отдельному service user с ограниченным доступом; test user не должен их читать. Новый backend port3001 не открывать наружу: публичные80/443 обслуживает Caddy, SSH22 остаётся для управления. Проверить firewall и фактическую bind-конфигурацию, а не предполагать loopback только по адресу reverse_proxy. Before/after manifest включает DB/session/journal hashes и точные code/UI checksums, без содержимого секретов.

Для polling сохранить durable inbox, update/cycle references и прежние статусы доставки; новый process не должен начинать с произвольного offset или повторять unknown. Проверка webhook/polling конфигурации и первый production consumer выполняются только в cutover. При прямой свежей DB/session/auth-secret копии сохранение домена позволяет сохранить сессии, но это должно быть подтверждено actual smoke; при выбранном сбросе auth отдельно предупредить владельца о необходимости повторного входа.

Code archive проверить по SHA256 и allowlist. Различать прямой перенос свежей согласованной точки и восстановление старого snapshot. При прямом переносе фиксируются DB/session/journal и относящийся к ним auth secret как одна согласованная точка; приглашения/сессии не повышать и не сбрасывать молча. Если выбирается восстановление с инвалидированием сессий/инвайтов — использовать существующий prepare-identity-restore и manifest, `approvedForRestore:false` не обходить; это отдельное явно согласованное действие. Выполнить reconciliation числовых Telegram bindings, access versions, результатов, истории, drafts, discussion, command receipts и inbox/outbox. Не восстанавливать ссылки по именам, не retry unknown deliveries. Производственные секреты переносятся закрыто, в отчёты не попадают.

Ставить DB/session только с остановленными writers. Проверить hashes обеих половин до запуска, выделить согласованное journal/Sheets generation. При ошибке partial installation вернуть обе прежние половины и их журнал; не запускать неполную пару. Перед запуском использовать offline pure reader checks. Не считать TELEGRAM_UPDATE_MODE=disabled универсальным выключателем senders: при наличии токена фоновые delivery workers могут работать. Предварительный actual-server smoke допустим только на отдельной disposable копии без production credentials/adapters. Рабочий production process с credentials запускается после остановки старого consumer в разрешённом cutover; затем проверить ready/exactrevision/scoped доступ и отсутствие второго consumer на Selectel. Реальные дополнительные smoke sends только согласованным адресатам.

## Откат и границы доказательств

Ранее выполненный disposable Linux systemd drill подтвердил persistent mask после daemon-reload, отказ запуска неполной пары, rollback обеих половин, complete pair+fresh journal restart. Native test service не прерывался, sends0. Это не host reboot/powerloss и не проверка PM2 автоматики production.

Работающий production reader89b166a7dd72 уже поддерживает schema14. Старый schema11 reader6665a14112d5 остаётся запрещённой целью после новых записей. Offline current-source probe проверяет обе актуальные pure reader реализации без импорта server bundle. Дополнительно месячный merged rehearsal проверяет чтение будущего состояния текущим production reader.

Совместимость чтения не равна полноценному откату: старый producer имеет cap2000 вместо30000 и не сохраняет новые cleanup metadata. Такой откат не обеспечивает дальнейшую месячную работу; требуется совместимый rollback artifact/явно ограниченный режим на Алматы. При code-only rollback с совместимым reader не откатывать DB к старой копии и не терять новые результаты. При data restore нужен отдельный согласованный reconciliation и paired manifest. Не переключать A обратно на Selectel автоматически. Старый VPS/закрытые копии не удаляются до подтверждения успешного переноса и отдельного разрешения на удаление.

## Контроль первого месяца

Горизонт прогноза —80участников,60массовых поручений/30дней, пять факультетов, полный return/resubmit/accept и перенос срока. Учитываются реальные действующие администраторы источника, существующие receipts/inbox/прочие delivery categories. Статусы unknown/sent/failed из источника не изменяются тестовым сценарием. Synthetic cohort существует только в закрытой локальной копии; сетевые adapters и реальные sends не вызываются.

Проверять имеющуюся service diagnostics и запас перед массовой серией, минимум ежедневно. Warning начинается22500/30000faculty_task записей; не запускать серию, для которой недостаточно места. Hard-cap отказ атомарный, exact old-key replay остаётся доступен. Автоматической retention/эвикции ledger нет. Удаление сообщений Telegram не освобождает capacity. До достижения warning согласовать следующий горизонт/хранение; не удалять sent/unknown вручную. Месячный результат не доказывает бессрочную эксплуатацию и расход других категорий при неизвестной будущей core нагрузке.

## Ручная приёмка и решение о выпуске

Auto-refresh владелец подтвердил, полный цикл участника iPhone также подтверждён. Для последнего UI остаются native проверки на доступных клиентских платформах: исключение/возврат singleton получателя без потери списка; новый результат появляется у администратора; принятие убирает старое уведомление; header admin shortcut и edit profile; раскрытие лучших слотов. Нативные Telegram клиенты нельзя заменить responsive browser viewport. Отсутствующие Android/Desktop результаты честно оставить открытыми.

Целевой сервер выбран владельцем: Алматы. Порядок завершается отдельным решением о допустимом горизонте пилота, native остатке и разрешении на production переключение. Подготовленные архивы, source audits и успешные mock suites сами по себе не являются этим разрешением.
