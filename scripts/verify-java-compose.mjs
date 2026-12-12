import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { freemem, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

// Exercise the real Compose db and packaged Java app, never an existing local/live database.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const project = `megabot-b01-${randomUUID().slice(0, 8)}`;
const output = join(root, 'output', project);
await mkdir(output, { recursive: true });
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|PATHEXT|SystemRoot|windir|ComSpec|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramFiles|ProgramFiles\(x86\))$/i.test(key)));
const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
const jar = join(root, 'backend', 'target', 'megabot-0.0.1-SNAPSHOT.jar');
const browserSmoke = process.argv.includes('--browser');
const loadSmoke = process.argv.includes('--load');
const restoreSmoke = process.argv.includes('--restore');
const kafkaSmoke = process.argv.includes('--kafka');
assert(!kafkaSmoke || loadSmoke, '--kafka requires --load');
const sheetValuesPath = process.argv.find(arg => arg.startsWith('--sheet-values='))?.slice('--sheet-values='.length);
assert(!sheetValuesPath || browserSmoke, '--sheet-values requires --browser');
const participantId = sheetValuesPath ? 'organizer' : 'b01_probe';
const participantName = sheetValuesPath ? 'Synthetic Participant 1' : 'B01 synthetic participant';
assert(existsSync(jar), 'Build backend/mvnw verify before running this drill');

async function run(command, args, redact) {
  const child = spawn(command, args, { cwd: root, env, windowsHide: true, timeout: 120_000 });
  let stdout = '', stderr = '';
  child.stdout.on('data', data => { stdout += data; });
  child.stderr.on('data', data => { stderr += data; });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error(`${command} failed (${code}): ${redact ? (stderr + '\n' + stdout).replaceAll(redact, '[session]').slice(-4000) : stderr}`)));
  });
  return stdout.trim();
}
async function until(label, check, timeout = 120_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (app && (app.exitCode !== null || app.signalCode !== null)) throw new Error(`Java exited during ${label}; see ${output}`);
    if (await check()) return;
    await delay(500);
  }
  throw new Error(`Timed out: ${label}`);
}
const emptyEnv = join(output, 'empty.env');
const override = join(output, 'override.yaml');
async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
// Docker may assign a different ephemeral mapping after stop/up: reserve one port for this run.
const dbPort = await freePort();
let appPort = await freePort();
while (appPort === dbPort) appPort = await freePort();
let kafkaPort;
if (kafkaSmoke) {
  do { kafkaPort = await freePort(); } while ([dbPort, appPort].includes(kafkaPort));
}
let browserPort;
if (browserSmoke) {
  do { browserPort = await freePort(); } while ([dbPort, appPort, kafkaPort].includes(browserPort));
}
await writeFile(emptyEnv, '');
await writeFile(override, `services:
  db:
    restart: "no"
    environment:
      POSTGRES_DB: b01_drill
      POSTGRES_USER: b01_admin
      POSTGRES_PASSWORD: b01_admin_disposable
      MEGABOT_DB_USERNAME: b01_app
      MEGABOT_DB_PASSWORD: b01_app_disposable
    ports: !override
      - "127.0.0.1:${dbPort}:5432"
${restoreSmoke ? `  restore-db:
    image: postgres:17.11-alpine3.24
    environment:
      POSTGRES_DB: b01_restored
      POSTGRES_USER: b01_admin
      POSTGRES_PASSWORD: b01_admin_disposable
      MEGABOT_DB_USERNAME: b01_app
      MEGABOT_DB_PASSWORD: b01_app_disposable
    volumes:
      - ./backend/docker/postgres/001-create-app-user.sh:/docker-entrypoint-initdb.d/001-create-app-user.sh:ro
    healthcheck:
      test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "b01_admin", "-d", "b01_restored"]
      interval: 2s
      timeout: 3s
      retries: 15
` : ''}
${kafkaSmoke ? `  kafka:
    environment:
      KAFKA_ADVERTISED_LISTENERS: HOST://localhost:${kafkaPort},INTERNAL://kafka:29092
    ports: !override
      - "127.0.0.1:${kafkaPort}:9092"
` : ''}
`);
const composeArgs = ['compose', ...(kafkaSmoke ? ['--profile', 'kafka'] : []), '--project-name', project, '--env-file', emptyEnv,
  '-f', join(root, 'compose.yaml'), '-f', override];
const compose = (...args) => run('docker', [...composeArgs, ...args]);
const sql = query => compose('exec', '-T', 'db', 'psql', '-U', 'b01_admin', '-d', 'b01_drill', '-At', '-v', 'ON_ERROR_STOP=1', '-c', query);
const context = JSON.parse(await run('docker', ['context', 'inspect']));
assert.match(context[0].Endpoints.docker.Host, /^(npipe:\/\/|unix:\/\/)/, 'Only a local Docker daemon is allowed');
const version = await run(java, ['--version']);
assert.match(version, /^(openjdk|java) 21[. ]/, 'This drill requires the configured Java 21');
assert.equal(await run('docker', ['ps', '-aq', '--filter', `label=com.docker.compose.project=${project}`]), '', 'Project must be new');
assert.equal(await run('docker', ['volume', 'ls', '-q', '--filter', `label=com.docker.compose.project=${project}`]), '', 'Project volume must be new');
const base = `http://127.0.0.1:${appPort}`;
let app, appExit, dbUrl, volume;
const evidence = { project, java: version.split('\n')[0], checks: [], passed: false };
const importArgs = [];
if (browserSmoke) {
  const digest = value => createHash('sha256').update(value).digest('hex');
  const { tsImport } = await import('tsx/esm/api');
  const { encodeGoogleSheetsDatabaseSnapshot, exportReadyGoogleSheetsSnapshot } =
    await tsImport('../src/googleSheetsDatabase.ts', import.meta.url);
  const now = new Date().toISOString();
  const state = {
    users: [{ id: 'b01_probe', username: 'b01_probe', realName: 'B01 synthetic participant', role: 'organizer',
      avatarSeed: 'probe', active: true, registered: true }],
    meetings: [{ id: 'b09_imported_meeting', title: 'B09 imported meeting', date: now.slice(0,10), time: '09:00',
      duration: 1, hostId: 'b01_probe', participants: 'all', audiencePolicy: 'snapshot', audienceUserIds: ['b01_probe'],
      attendeeIds: ['b01_probe'], status: 'completed', googleCalendarEventId: 'b09_legacy_calendar_event' }],
    tasks: [{ id: 'b09_imported', title: 'B09 imported task', description: '', deadline: now.slice(0, 10),
      assignedTo: null, creatorId: 'b01_probe', sow: '', tips: [], status: 'open', priority: 'normal', createdAt: now }],
    events: [{ id: 'b09_browser_event', name: 'Synthetic event', status: 'active', createdAt: now, createdBy: 'b01_probe' }],
    competencies: [], facultyCompetencies: [], availabilities: {}, messages: {}, settings: { databaseRevision: 7 },
  };
  const sheets = sheetValuesPath ? JSON.parse(await readFile(sheetValuesPath, 'utf8')) : {
    meta: [['key','value'], ['data_present',true], ['sync_state','ready'], ['schema_version',14],
      ['revision',7], ['task_workflows_sha256',digest('[]')]],
    snapshot: [['chunk_index','data'], ...encodeGoogleSheetsDatabaseSnapshot(state)],
  };
  const { snapshot, report } = await exportReadyGoogleSheetsSnapshot(
    { spreadsheetId: 'synthetic', credentialsFile: 'unused', enabled: true }, {
      request: async (_config, route) => {
        if (route === '?fields=sheets.properties(title)')
          return { sheets: Object.keys(sheets).map(title => ({ properties: { title } })) };
        assert(route.startsWith('/values:batchGet?'));
        return { valueRanges: new URLSearchParams(route.split('?')[1]).getAll('ranges')
          .map(range => ({ range, values: sheets[range.match(/^'([^']+)'/)[1]] })) };
      },
    });
  evidence.checks.push({ name: 'ready-snapshot-export', source: sheetValuesPath ? 'sheet-values' : 'inline-fixture',
    revision: report.revision, fileChecksum: report.fileChecksum });
  const snapshotFile = join(output, 'synthetic-snapshot.json');
  const reportFile = join(output, 'synthetic-export-report.json');
  const runtimeFile = join(output, 'synthetic-runtime.json');
  const runtime = JSON.stringify({ version: 2, panels: {}, pendingSheetExports: [participantId], slotDrafts: {} });
  await writeFile(snapshotFile, snapshot);
  await writeFile(reportFile, JSON.stringify({ ...report, backupFile: snapshotFile }));
  await writeFile(runtimeFile, runtime);
  importArgs.push('--megabot.legacy-staging.enabled=true', '--megabot.legacy-staging.local-import=true',
    `--legacy-snapshot=${snapshotFile}`, `--legacy-checkout=${root}`, `--legacy-export-report=${reportFile}`,
    `--legacy-runtime=${runtimeFile}`, `--legacy-runtime-checksum=${digest(runtime)}`, '--legacy-source-calendar-id=synthetic-calendar');
}
async function health(kind, cookie = false) {
  try {
    const response = await fetch(`${base}/actuator/health/${kind}`, {
      signal: AbortSignal.timeout(10000), headers: cookie ? { Cookie: 'megabot_session=b01-stale-cookie' } : {},
    });
    return { code: response.status, status: (await response.json()).status };
  } catch { return null; }
}
function startApp(label, extraArgs = []) {
  const log = createWriteStream(join(output, `${label}.log`));
  app = spawn(java, ['-Xmx384m', '-jar', jar, '--spring.profiles.active=local',
    '--server.address=127.0.0.1', `--server.port=${appPort}`,
    `--spring.datasource.url=${dbUrl}`, '--spring.datasource.username=b01_app',
    '--spring.datasource.password=b01_app_disposable', `--spring.datasource.hikari.connection-timeout=${kafkaSmoke ? 5000 : 1500}`,
    '--spring.datasource.hikari.validation-timeout=1000', '--spring.datasource.hikari.maximum-pool-size=5',
    '--megabot.delivery.enabled=false',
    `--megabot.telegram.incoming-mode=${kafkaSmoke ? 'kafka-slot' : 'disabled'}`, '--megabot.auth.telegram.bot-token=',
    ...(kafkaSmoke ? [`--spring.kafka.bootstrap-servers=localhost:${kafkaPort}`, '--megabot.telegram.bot-id=123',
      '--megabot.telegram.bot-username=megabot_fixture',
      '--megabot.telegram.webhook-secret=fixture_secret_01234567890123456789'] : []),
    ...(browserSmoke ? [`--megabot.security.allowed-origins=http://127.0.0.1:${browserPort}`] : []),
    ...importArgs, ...extraArgs,
    '--megabot.integrations.telegram.mode=fake', '--megabot.integrations.google.mode=fake'],
    { cwd: output, env, windowsHide: true });
  app.stdout.pipe(log); app.stderr.pipe(log);
  appExit = new Promise((resolve, reject) => {
    app.once('error', reject);
    app.once('close', code => { log.end(); resolve(code); });
  });
}
async function stopApp() {
  if (!app) return;
  if (app.exitCode === null && app.signalCode === null) app.kill();
  await appExit;
  app = null;
}
async function submitTelegramSlotCommand(telegramId, updateId, endpoint = base) {
  const response = await fetch(`${endpoint}/api/v1/telegram/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json',
      'X-Telegram-Bot-Api-Secret-Token': 'fixture_secret_01234567890123456789' },
    body: JSON.stringify({ update_id: updateId, message: {
      message_id: 51, date: Math.floor(Date.now() / 1000), text: '/slots',
      chat: { type: 'private', id: telegramId }, from: { id: telegramId, first_name: 'Synthetic', is_bot: false },
    } }),
    signal: AbortSignal.timeout(15_000),
  });
  await response.text();
  return response.status;
}

async function verifyWebhookDatabaseRecovery(updateId) {
  const inbox = `from telegram_inbox where bot_id='123' and update_id=${updateId}`;
  assert.equal(await sql(`select count(*) ${inbox}`), '0');
  let upstreamStatus;
  let upstreamError;
  const proxy = createHttpServer(async (request, response) => {
    try {
      const upstream = await fetch(`${base}${request.url}`, {
        method: 'POST',
        headers: {
          'Content-Type': request.headers['content-type'],
          'X-Telegram-Bot-Api-Secret-Token': request.headers['x-telegram-bot-api-secret-token'],
        },
        body: request,
        duplex: 'half',
        signal: AbortSignal.timeout(10_000),
      });
      await upstream.arrayBuffer();
      upstreamStatus = upstream.status;
    } catch (error) {
      upstreamError = error;
    } finally {
      response.destroy();
    }
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  try {
    await assert.rejects(submitTelegramSlotCommand(70001, updateId,
      `http://127.0.0.1:${proxy.address().port}`), error => error.cause?.code === 'UND_ERR_SOCKET');
    assert.ifError(upstreamError);
    assert.equal(upstreamStatus, 200);
  } finally {
    proxy.close();
  }
  assert.equal(await sql(`select count(*) ${inbox}`), '1');
  assert.equal(await submitTelegramSlotCommand(70001, updateId), 200);
  await until('Telegram command completed after lost response',
    async () => await sql(`select count(*) ${inbox} and status='completed'`) === '1', 30_000);
  assert.equal(await sql(`select count(*) from outbox_events o where o.aggregate_id = (select id ${inbox})
    and o.event_type='telegram_command_reply'`), '1');
  evidence.checks.push({ name: 'local-kafka-webhook-database-recovery', webhookDuringDatabaseOutage: 503,
    committedResponseDropped: true, retryStatus: 200, completedCommands: 1, replyEffects: 1 });
}

async function verifyKafkaOutage() {
  const updateId = 90100;
  const command = "select count(*) from telegram_inbox where bot_id='123' and update_id=90100 and status='completed'";
  await compose('stop', 'kafka');
  const read = await health('liveness');
  assert.equal(read?.code, 200);
  assert.equal(await submitTelegramSlotCommand(70001, updateId), 503);
  await until('durable command processed while Kafka is down', async () => await sql(command) === '1', 30_000);
  await compose('up', '-d', '--wait', 'kafka');
  await until('Telegram webhook accepts retry after Kafka restart',
    async () => await submitTelegramSlotCommand(70001, updateId) === 200, 30_000);
  assert.equal(await submitTelegramSlotCommand(70001, updateId), 200);
  await until('Kafka command after outage completed', async () => await sql(command) === '1', 30_000);
  assert.equal(await sql(`select count(*) from outbox_events o join telegram_inbox i on i.id=o.aggregate_id
    where i.bot_id='123' and i.update_id=${updateId} and o.event_type='telegram_command_reply'`), '1');
  evidence.checks.push({ name: 'local-kafka-outage-recovery', webhookDuringOutage: 503,
    livenessDuringOutage: 200, completedCommandsAfterRetry: 1, replyEffectsAfterRetry: 1 });
}

async function createCommandTopic() {
  await compose('exec', '-T', 'kafka', '/opt/kafka/bin/kafka-topics.sh',
    '--bootstrap-server', 'localhost:29092', '--create', '--topic', 'megabot.telegram.commands',
    '--partitions', '1', '--replication-factor', '1');
}

async function verifyKafkaEmptyStorage() {
  const commands = "select count(*) from telegram_inbox where bot_id='123' and update_id in (90101,90102)";
  await stopApp();
  startApp('kafka-publisher-only', ['--spring.kafka.listener.auto-startup=false', '--megabot.telegram.kafka-recovery-enabled=false']);
  await until('publisher-only readiness', async () => (await health('readiness'))?.status === 'UP');
  assert.equal(await submitTelegramSlotCommand(70001, 90101), 200);
  assert.equal(await submitTelegramSlotCommand(70002, 90102), 200);
  assert.equal(await sql(`${commands} and status='received'`), '2');
  await stopApp();

  await compose('stop', 'kafka');
  await compose('rm', '-f', 'kafka');
  const volume = await run('docker', ['volume', 'ls', '-q', '--filter', `label=com.docker.compose.project=${project}`,
    '--filter', 'label=com.docker.compose.volume=megabot-kafka-data']);
  assert.equal(volume, `${project}_megabot-kafka-data`);
  await run('docker', ['volume', 'rm', volume]);
  await compose('up', '-d', '--wait', 'kafka');
  await createCommandTopic();
  startApp('kafka-empty-storage');
  await until('fresh broker readiness', async () => (await health('readiness'))?.status === 'UP');
  await until('both commands recovered without their Kafka records',
    async () => await sql(`${commands} and status='completed'`) === '2', 60_000);
  assert.equal(await submitTelegramSlotCommand(70001, 90101), 200);
  assert.equal(await submitTelegramSlotCommand(70002, 90102), 200);
  assert.equal(await submitTelegramSlotCommand(70001, 90103), 200);
  await until('new command processed after recovery',
    async () => await sql("select count(*) from telegram_inbox where bot_id='123' and update_id=90103 and status='completed'") === '1', 30_000);
  assert.equal(await sql(`select count(*) from outbox_events o join telegram_inbox i on i.id=o.aggregate_id
    where i.bot_id='123' and i.update_id in (90101,90102,90103) and o.event_type='telegram_command_reply'`), '3');
  evidence.checks.push({ name: 'local-kafka-empty-storage', acknowledgedBeforeConsumption: true,
    originalVolumeDeleted: true, recoveredCommands: 2, replyEffectsIncludingProbe: 3 });
}

async function sampleLoadResources(containerIds) {
  const docker = run('docker', ['stats', '--no-stream', '--format', '{{json .}}', ...containerIds]);
  const javaRss = process.platform === 'win32'
    ? run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${app.pid}).WorkingSet64`])
    : run('ps', ['-o', 'rss=', '-p', String(app.pid)]).then(kib => Number(kib) * 1024);
  const pool = sql(`select jsonb_build_object('connections', count(*),
    'active', count(*) filter (where state = 'active')) from pg_stat_activity
    where datname = current_database() and usename = 'b01_app'`);
  const [lines, javaWorkingSet, poolSample] = await Promise.all([docker, javaRss, pool]);
  assert.ok(Number(javaWorkingSet) > 0);
  const containers = lines.split(/\r?\n/).map(line => {
    const stats = JSON.parse(line);
    return { name: stats.Name, memory: stats.MemUsage, cpu: stats.CPUPerc };
  });
  assert.equal(containers.length, containerIds.length);
  const dbPool = JSON.parse(poolSample);
  assert.ok(dbPool.connections > 0 && dbPool.connections <= 5, 'Expected one application pool of at most five connections');
  return { javaRssBytes: Number(javaWorkingSet), hostTotalBytes: totalmem(), hostFreeBytes: freemem(), containers, dbPool };
}

async function verifyApiLoad() {
  const participants = 180, clients = 20, rounds = 10;
  const tokens = Array.from({ length: clients }, () => randomUUID());
  const hashes = tokens.map(token => createHash('sha256').update(token).digest('hex'));
  await sql(`insert into users(id,username,real_name,role,registered,telegram_id)
    select 'load_'||n,'load_'||n,'Synthetic load '||n,'organizer',true,70000+n from generate_series(1,${participants}) n`);
  await sql(`insert into sessions(token_hash,user_id,expires_at) values
    ${hashes.map((hash, index) => `('${hash}','load_${index + 1}',now()+interval '10 minutes')`).join(',')}`);
  const week = await sql("select date_trunc('week', now() at time zone 'Europe/Moscow')::date");
  const loadContainers = kafkaSmoke ? [await compose('ps', '-q', 'db'), await compose('ps', '-q', 'kafka')] : [];
  const idleResources = kafkaSmoke ? await sampleLoadResources(loadContainers) : null;
  const start = performance.now();
  const traffic = Promise.all(tokens.map(async (token, client) => {
    const durations = [];
    let version = 0;
    for (let round = 0; round < rounds; round++) {
      const write = (round + client) % 2 === 0;
      if (kafkaSmoke && round === 2) {
        for (let copy = 0; copy < 2; copy++) {
          assert.equal(await submitTelegramSlotCommand(70001 + client, 90001 + client), 200);
        }
      }
      const apiStart = performance.now();
      const response = await fetch(write ? `${base}/api/v1/availability/weeks/${week}` : `${base}/api/state`, {
        headers: { Cookie: `megabot_session=${token}` }, signal: AbortSignal.timeout(15_000),
        ...(write ? {
          method: 'PUT',
          headers: { Cookie: `megabot_session=${token}`, Origin: base, 'Content-Type': 'application/json' },
          body: JSON.stringify({ outOfWeek: false, expectedVersion: version,
            days: [{ date: week, status: 'available', startMinutes: [version % 2 === 0 ? 1020 : 1080] }] }),
        } : {}),
      });
      assert.equal(response.status, 200);
      const body = await response.json();
      if (write) assert.equal(body.version, ++version);
      else assert.ok(Array.isArray(body.users) && body.users.length >= participants);
      durations.push({ write, ms: performance.now() - apiStart });
    }
    return durations;
  }));
  const [samples, concurrentResources] = await Promise.all([
    traffic.then(results => ({ results, elapsedMs: Math.round(performance.now() - start) })),
    kafkaSmoke ? sampleLoadResources(loadContainers) : Promise.resolve(null),
  ]);
  const summarize = write => {
    const sorted = samples.results.flat().filter(sample => sample.write === write).map(sample => sample.ms).sort((a, b) => a - b);
    return { requests: sorted.length, p95Ms: Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
      maxMs: Math.round(sorted.at(-1)) };
  };
  assert.equal(await sql(`select count(*) from availability_weeks w join availability_days d on d.week_id=w.id
    join availability_slots s on s.day_id=d.id where w.user_id ~ '^load_[0-9]+$'
    and w.week_start='${week}' and w.version=5 and s.start_minute=1020`), String(clients));
  evidence.checks.push({ name: 'local-api-mixed-load', participants, clients, reads: summarize(false),
    writes: summarize(true), verifiedFinalSlots: clients, elapsedMs: samples.elapsedMs });
  if (kafkaSmoke) {
    evidence.checks.push({ name: 'local-stack-resource-samples', idle: idleResources, concurrent: concurrentResources });
    const completed = "select count(*) from telegram_inbox where bot_id='123' and update_id between 90001 and 90020 and status='completed'";
    await until('Kafka load consumed', async () => await sql(completed) === String(clients), 30_000);
    assert.equal(await sql(`select count(*) from outbox_events o join telegram_inbox i on i.id=o.aggregate_id
      where i.bot_id='123' and i.update_id between 90001 and 90020 and o.event_type='telegram_command_reply'`), String(clients));
    assert.equal(await sql("select count(*) from notification_deliveries where status='sent'"), '0');
    let consumerLag;
    await until('Kafka load offsets committed', async () => {
      const offsets = await compose('exec', '-T', 'kafka', '/opt/kafka/bin/kafka-consumer-groups.sh',
        '--bootstrap-server', 'localhost:29092', '--describe', '--group', 'megabot-telegram');
      const row = offsets.match(/^megabot-telegram\s+megabot\.telegram\.commands\s+0\s+\d+\s+\d+\s+(\d+)\s/m);
      consumerLag = row ? Number(row[1]) : null;
      return consumerLag === 0;
    }, 30_000);
    evidence.checks.push({ name: 'local-kafka-mixed-load', webhookRequests: 2 * clients,
      completedCommands: clients, replyEffects: clients, sentDeliveries: 0, consumerLag });
  }
}
async function verifyBackupRestore() {
  const fingerprint = user => `select jsonb_build_object(
    'users', (select count(*) from users),
    'participant', (select real_name from users where id='${user}'),
    'meetings', (select count(*) from meetings),
    'tasks', (select count(*) from tasks),
    'slots', (select count(*) from availability_slots),
    'sent', (select count(*) from notification_deliveries where status='sent'),
    'migrations', (select count(*) from flyway_schema_history where success),
    'legacyArchiveSha256', (select jsonb_agg(encode(sha256(original_bytes),'hex') order by migration_run_id) from legacy_snapshot_sources)
  )`;
  const source = JSON.parse(await sql(fingerprint(participantId)));
  const sourceContainer = await compose('ps', '-q', 'db');
  await compose('up', '-d', '--wait', 'restore-db');
  const restoreContainer = await compose('ps', '-q', 'restore-db');
  assert.ok(sourceContainer && restoreContainer && sourceContainer !== restoreContainer);
  const archive = join(output, 'rehearsal.dump');
  const start = performance.now();
  await compose('exec', '-T', 'db', 'pg_dump', '-U', 'b01_admin', '-d', 'b01_drill', '-Fc', '-f', '/tmp/b01-restore.dump');
  await run('docker', ['cp', `${sourceContainer}:/tmp/b01-restore.dump`, archive]);
  await compose('stop', 'db');
  await run('docker', ['cp', archive, `${restoreContainer}:/tmp/b01-restore.dump`]);
  await compose('exec', '-T', 'restore-db', 'pg_restore', '-U', 'b01_admin', '-d', 'b01_restored',
    '--exit-on-error', '--single-transaction', '/tmp/b01-restore.dump');
  const restored = await compose('exec', '-T', 'restore-db', 'psql', '-U', 'b01_app', '-d', 'b01_restored',
    '-At', '-v', 'ON_ERROR_STOP=1', '-c', fingerprint(participantId));
  assert.deepEqual(JSON.parse(restored), source);
  evidence.checks.push({ name: 'local-logical-backup-restore', elapsedMs: Math.round(performance.now() - start),
    independentPostgres: true, sourceStoppedDuringRestore: true, permissionsVerifiedAsAppRole: true,
    backupSha256: createHash('sha256').update(await readFile(archive)).digest('hex'), ...source });
}
async function verifyBrowser() {
  assert(process.env.npm_execpath, 'Run through npm run verify:java-compose -- --browser');
  const vite = join(root, 'node_modules/vite/bin/vite.js');
  const frontend = join(output, 'frontend');
  await run(process.execPath, [vite, 'build', '--mode', 'java', '--outDir', frontend]);
  const port = browserPort;
  const url = `http://127.0.0.1:${port}`;
  const token = randomUUID();
  const hash = createHash('sha256').update(token).digest('hex');
  await sql(`insert into sessions(token_hash,user_id,expires_at) values ('${hash}','${participantId}',now()+interval '10 minutes')`);
  const preview = spawn(process.execPath, [vite, 'preview', '--mode', 'java', '--host', '127.0.0.1',
    '--port', String(port), '--strictPort', '--outDir', frontend],
    { cwd: root, env: { ...env, MEGABOT_JAVA_API_PORT: String(appPort) }, stdio: 'ignore', windowsHide: true });
  const previewExit = once(preview, 'close');
  const cli = (...args) => run(process.execPath, [process.env.npm_execpath, 'exec', '--yes', '--package=@playwright/cli@0.1.22',
    '--', 'playwright-cli', `-s=${project}`, ...args], token);
  try {
    await until('frontend preview', async () => {
      if (preview.exitCode !== null) throw new Error('Java frontend preview exited');
      try { return (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; }
    });
    await cli('open', 'about:blank', '--config', 'scripts/playwright-ci.json');
    // Pass the disposable session through the local script, never through CLI arguments or logs.
    const scenario = join(output, 'browser.js');
    await writeFile(scenario, `async page => {
      await page.context().addCookies([{name:'megabot_session',value:${JSON.stringify(token)},url:${JSON.stringify(url)},httpOnly:true}]);
      await page.route('https://telegram.org/**', route => route.abort());
      const stateResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/state');
      await page.goto(${JSON.stringify(url)});
      const state = await stateResponse;
      if (state.status() !== 200) throw new Error('Java state returned ' + state.status());
      if (!(await state.json()).tasks.some(task => task.id === 'b09_imported')) throw new Error('Imported task missing from Java state');
      await page.getByText(${JSON.stringify(participantName)}, {exact:false}).first().waitFor();
      await page.getByRole('button', {name:'Слоты',exact:true}).first().click();
      await page.getByRole('button', {name:'Я в ауте',exact:true}).first().waitFor();
      await page.locator('.mega-week').nth(1).getByRole('button', {name:/^Выбрать: 17:00/}).first().click();
      const saved = page.waitForResponse(response => response.request().method() === 'PUT'
        && new URL(response.url()).pathname.startsWith('/api/v1/availability/weeks/'));
      await page.getByRole('button', {name:'Сохранить неделю',exact:true}).click();
      const response = await saved;
      if (response.status() !== 200) throw new Error('Java availability returned ' + response.status());
      const week = await response.json();
      if (week.version !== 1 || !week.days.some(day => day.startMinutes.includes(1020))) throw new Error('Java did not save the selected slot');
      await page.getByRole('button', {name:'Сохранить неделю',exact:true}).waitFor({state:'hidden'});
      await page.getByRole('button', {name:'Встречи',exact:true}).click();
      await page.locator('.mega-suggestion-weeks button').nth(1).click();
      const searched = page.waitForResponse(response => response.request().method() === 'POST'
        && ['/api/v1/availability/suggestions', '/api/meeting/suggest'].includes(new URL(response.url()).pathname));
      await page.getByRole('button', {name:'Найти',exact:true}).click();
      const search = await searched;
      if (new URL(search.url()).pathname !== '/api/v1/availability/suggestions' || search.status() !== 200) {
        throw new Error('Java slot suggestions returned ' + search.status() + ' from ' + new URL(search.url()).pathname);
      }
      const suggestions = await search.json();
      const savedDay = week.days.find(day => day.startMinutes.includes(1020));
      if (!suggestions.some(item => item.date === savedDay.date && item.startMinute === 1020 && item.durationMinutes === 60)) {
        throw new Error('Java slot suggestions omitted the saved 17:00 slot');
      }
      await page.locator('.mega-best-slots button').filter({hasText:'17:00–18:00'}).first().click();
      if (await page.locator('input[type=date]').inputValue() !== savedDay.date
          || await page.locator('input[type=time]').inputValue() !== '17:00') {
        throw new Error('Java suggestion did not populate the meeting form');
      }
      const scheduled = page.waitForResponse(response => response.request().method() === 'POST'
        && new URL(response.url()).pathname === '/api/v1/meetings');
      await page.getByRole('button', {name:'Запланировать собрание',exact:true}).click();
      const scheduledResponse = await scheduled;
      if (scheduledResponse.status() !== 201) throw new Error('Suggested meeting returned ' + scheduledResponse.status());
      const scheduledMeeting = await scheduledResponse.json();
      const answered = page.waitForResponse(response => response.request().method() === 'POST'
        && new URL(response.url()).pathname === '/api/v1/meetings/' + scheduledMeeting.id + '/rsvp');
      const meetingCard = page.locator('.mega-meeting-card').filter({has:page.getByRole('heading', {name:'Общее собрание',exact:true})});
      const attend = meetingCard.getByRole('button', {name:'Приду',exact:true});
      await attend.click();
      const answer = await answered;
      if (answer.status() !== 200 || (await answer.json()).response !== 'yes') throw new Error('Java RSVP returned ' + answer.status());
      await meetingCard.getByRole('button', {name:'Приду',exact:true,pressed:true}).waitFor();
      await page.getByRole('button', {name:'Назначить событие',exact:true}).click();
      await page.locator('label').filter({has:page.getByRole('radio',{name:/Монтаж/})}).click();
      await page.getByRole('combobox',{name:'Мероприятие',exact:true}).selectOption('b09_browser_event');
      const date = new Date(Date.now() + 7 * 86400000).toISOString().slice(0,10);
      await page.locator('input[type=date]').fill(date);
      await page.locator('input[type=time]').fill('23:00');
      await page.getByRole('combobox',{name:'Длительность',exact:true}).selectOption('12');
      const created = page.waitForResponse(response => response.request().method() === 'POST'
        && new URL(response.url()).pathname === '/api/v1/meetings');
      await page.getByRole('button',{name:'Запланировать монтаж',exact:true}).click();
      const meeting = await created;
      if (meeting.status() !== 201 || (await meeting.json()).durationMinutes !== 720) throw new Error('Java meeting returned ' + meeting.status());
      await page.getByRole('button',{name:'Назначить событие',exact:true}).waitFor();
      await page.getByRole('button',{name:'Задачи',exact:true}).click();
      await page.getByRole('button',{name:'Создать задачу',exact:true}).click();
      await page.getByRole('textbox',{name:'Название задачи',exact:true}).fill('B09 synthetic task');
      await page.getByRole('button',{name:'Открытая',exact:true}).click();
      await page.getByLabel('Дедлайн задачи, до конца дня по московскому времени',{exact:true}).fill(date);
      const taskResult = page.waitForResponse(response => response.request().method() === 'POST'
        && new URL(response.url()).pathname === '/api/task/create');
      await page.getByRole('button',{name:'Сохранить задачу',exact:true}).click();
      const task = await taskResult;
      if (task.status() !== 200 || !(await task.json()).success) throw new Error('Java task returned ' + task.status());
      await page.getByText('Фильтры задач',{exact:true}).click();
      await page.getByRole('button',{name:'Свободные',exact:true}).click();
      await page.getByText('B09 imported task',{exact:true}).first().waitFor();
      await page.getByText('B09 synthetic task',{exact:true}).first().waitFor();
      return {passed:true};
    }`);
    try {
      const result = await cli('run-code', '--filename', scenario);
      assert(result.includes('"passed":true') && !result.includes('### Error'),
        `Java browser smoke failed: ${result.replaceAll(token, '[session]').slice(-4000)}`);
    } finally {
      await unlink(scenario);
      await sql(`delete from sessions where token_hash='${hash}'`);
    }
    assert.equal(await sql(`select count(*) from availability_slots s join availability_days d on d.id=s.day_id
      join availability_weeks w on w.id=d.week_id where w.user_id='${participantId}' and w.version=1 and s.start_minute=1020`), '1');
    assert.equal(await sql(`select count(*) from meetings where host_id='${participantId}' and event_id='b09_browser_event' and duration_minutes=720`), '1');
    assert.equal(await sql(`select count(*) from tasks where creator_id='${participantId}' and title='B09 synthetic task' and due_at is not null`), '1');
    assert.equal(await sql("select count(*) from notification_deliveries where status='sent'"), '0');
    evidence.checks.push({ name: 'java-browser-bootstrap', authenticatedState: true, slotsTab: true, slotPersisted: true,
      meetingPersisted: true, taskPersisted: true, importedTaskVisible: true, sentDeliveries: 0 });
  } finally {
    try { await cli('close'); } finally {
      if (preview.exitCode === null && preview.signalCode === null) preview.kill();
      await previewExit;
    }
  }
}
try {
  await compose('up', '-d', '--wait', 'db', ...(kafkaSmoke ? ['kafka'] : []));
  if (kafkaSmoke) await createCommandTopic();
  const address = await compose('port', 'db', '5432');
  assert.equal(address, `127.0.0.1:${dbPort}`);
  dbUrl = `jdbc:postgresql://127.0.0.1:${address.split(':')[1]}/b01_drill`;
  volume = `${project}_megabot-postgres-data`;
  const inspection = JSON.parse(await run('docker', ['volume', 'inspect', volume]));
  assert.equal(inspection[0].Labels['com.docker.compose.project'], project);
  startApp('startup');
  await until('fresh Java readiness', async () => (await health('readiness'))?.status === 'UP');
  assert.equal((await health('liveness')).code, 200);
  const migrations = Number(await sql('select count(*) from flyway_schema_history where success'));
  assert(migrations >= 32, `Expected current migrations, found ${migrations}`);
  if (!browserSmoke) await sql("insert into users(id,username,real_name,role,registered) values ('b01_probe','b01_probe','B01 synthetic participant','organizer',true)");
  evidence.checks.push({ name: 'compose-java-startup', migrations, readiness: 'UP', liveness: 'UP' });
  console.log('Compose + packaged Java started on isolated ports; migrations applied.');
  if (browserSmoke) await verifyBrowser();
  if (loadSmoke) await verifyApiLoad();
  if (kafkaSmoke) await verifyKafkaOutage();
  if (kafkaSmoke) await verifyKafkaEmptyStorage();

  await compose('stop', 'db');
  await until('DB failure must cause readiness 503/DOWN', async () => {
    const result = await health('readiness');
    return result?.code === 503 && result.status === 'DOWN';
  }, 45_000);
  assert.equal((await health('liveness')).code, 200);
  assert.equal((await health('liveness', true)).code, 200);
  assert.equal((await health('readiness', true)).code, 503);
  assert.equal((await fetch(`${base}/api/v1/me`, { signal: AbortSignal.timeout(5000) })).status, 401);
  if (kafkaSmoke) assert.equal(await submitTelegramSlotCommand(70001, 90104), 503);
  evidence.checks.push({ name: 'database-down', readinessCode: 503, livenessCode: 200 });
  console.log('Stopped owned database: readiness=503/DOWN, liveness=200.');
  await compose('up', '-d', '--wait', 'db', ...(kafkaSmoke ? ['kafka'] : []));
  await until('recovery without Java restart', async () => (await health('readiness'))?.status === 'UP');
  evidence.checks.push({ name: 'database-recovery', readiness: 'UP' });
  console.log('Database recovered; the running Java process became ready again.');
  if (kafkaSmoke) await verifyWebhookDatabaseRecovery(90104);

  await stopApp();
  if (restoreSmoke) await verifyBackupRestore();
  await compose('down'); // Preserve the owned named volume, recreate containers from scratch.
  await compose('up', '-d', '--wait', 'db', ...(kafkaSmoke ? ['kafka'] : []));
  const newAddress = await compose('port', 'db', '5432');
  assert.equal(newAddress, `127.0.0.1:${dbPort}`);
  dbUrl = `jdbc:postgresql://127.0.0.1:${newAddress.split(':')[1]}/b01_drill`;
  startApp('restart');
  await until('recreated containers and Java readiness', async () => (await health('readiness'))?.status === 'UP');
  assert.equal(await sql(`select real_name from users where id='${participantId}'`), participantName);
  assert.equal(Number(await sql('select count(*) from flyway_schema_history where success')), migrations);
  if (browserSmoke) {
    assert.equal(await sql("select count(*) from migration_runs where statistics->>'mappedTargetInserted'='true'"), '1');
    assert.equal(await sql('select count(*) from migration_rejects'), '0');
    assert.equal(await sql("select count(*) from notification_deliveries where status='sent'"), '0');
    assert.equal(await sql("select encode(sha256(original_bytes), 'hex') from legacy_snapshot_sources"),
      evidence.checks.find(check => check.name === 'ready-snapshot-export').fileChecksum);
    if (sheetValuesPath) {
      assert.equal(await sql("select count(*) from users where id in ('organizer','member','reserve')"), '3');
      assert.equal(await sql("select count(*) from faculties where id='fixture_faculty'"), '1');
      assert.equal(await sql("select text from bot_messages where id='fixture_message' and user_id='member'"), 'Synthetic historical message');
    }
    assert.equal(await sql("select count(*) from tasks where id='b09_imported'"), '1');
    assert.equal(await sql("select count(*) from calendar_links where meeting_id='b09_imported_meeting' and calendar_id='synthetic-calendar' and external_event_id='b09_legacy_calendar_event'"), '1');
    if (!sheetValuesPath) {
      assert.equal(await sql("select count(*) from meeting_invitations where meeting_id='b09_imported_meeting' and user_id='b01_probe' and rsvp='yes' and legacy_source and responded_at is null"), '1');
    }
    assert.equal(await sql('select pending_sheet_exports from legacy_runtime_archives'), '1');
    const reconciliation = JSON.parse(await sql(`select jsonb_build_object(
      'counts', statistics->'mappedTargetCounts', 'hashes', statistics->'mappedTargetHashesV1')
      from migration_runs where statistics->>'mappedTargetInserted'='true'`));
    assert.ok(Object.keys(reconciliation.counts).length > 0 && Object.keys(reconciliation.hashes).length > 0);
    evidence.checks.push({ name: 'import-after-java-restart', importedTaskRows: 1, migrationRuns: 1,
      calendarLinks: 1, archivedSheetExports: 1, rejects: 0, sentDeliveries: 0, ...reconciliation });
  }
  evidence.checks.push({ name: 'named-volume-and-java-restart', participantPreserved: true, migrationsUnchanged: true });
  console.log('Recreated Compose containers and restarted Java; named-volume data preserved.');
  evidence.passed = true;
} finally {
  await stopApp();
  await writeFile(join(output, 'result.json'), JSON.stringify(evidence, null, 2));
  // This unpredictable project and its label were checked; no other project's volume is removed.
  assert.match(project, /^megabot-b01-[a-f0-9]{8}$/);
  await compose('down', '--volumes');
}
console.log(JSON.stringify({ ...evidence, output }, null, 2));
