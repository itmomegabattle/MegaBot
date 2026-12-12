import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

// Only synthetic data, a loopback Telegram mock, and disposable child runtimes.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'megabot-latency-'));
const baseline = process.argv[2] && path.resolve(process.argv[2]);
const profile = process.env.TELEGRAM_LATENCY_PROFILE === '1';
const commandText = profile ? 'Профиль' : '/help';
const replyMethod = profile ? 'sendRichMessage' : 'sendMessage';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const fixture = {
  users: [{ id: 'u', telegramId: '200', username: '@synthetic', realName: 'Synthetic', role: 'organizer', registered: true }],
  faculties: [], facultyCompetencies: [], competencies: [], tasks: [], events: [], meetings: [], availabilities: {},
  messages: { u: Array.from({ length: 2000 }, (_, i) => ({ id: `m${i}`, userId: 'u', sender: 'bot', text: 'x'.repeat(1000), timestamp: new Date().toISOString() })) },
  settings: { databaseRevision: 1, availabilityWeekCount: 2, telegramInbox: Array.from({ length: 5500 }, (_, i) => ({
    updateId: i, chatKey: '999', payload: { update_id: i, message: { text: 'x'.repeat(1200) } },
    status: 'completed', receivedAt: new Date().toISOString(), availableAt: new Date().toISOString(), processedAt: new Date().toISOString(), attempts: 1,
  })) },
};
fs.writeFileSync(path.join(root, 'fixture.json'), JSON.stringify(fixture));
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
fs.writeFileSync(path.join(root, 'credentials.json'), JSON.stringify({ client_email: 'synthetic@example.invalid', private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }) }));

async function freePort() {
  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}

async function run(bundle, mode, label, sqlite = false) {
  const directory = path.join(root, label); fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, 'database.json'), JSON.stringify(fixture));
  let nextMessageId = 100000;
  let delayDeletion = false;
  const calls = [], held = [];
  const telegram = http.createServer((req, res) => {
    let body = ''; req.on('data', chunk => { body += chunk; }); req.on('end', () => {
      const payload = body ? JSON.parse(body) : {}; calls.push({ method: req.url.split('/').at(-1), payload, at: performance.now() });
      const reply = () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, result: req.url.endsWith('/' + replyMethod) ? { message_id: ++nextMessageId } : req.url.endsWith('/getMe') ? { id: 999, username: 'synthetic_bot', is_bot: true } : true })); };
      if (delayDeletion && req.url.endsWith('/deleteMessage')) held.push(reply); else reply();
    });
  });
  await new Promise(resolve => telegram.listen(0, '127.0.0.1', resolve));
  const port = await freePort();
  const harness = path.join(directory, 'child.cjs');
  fs.writeFileSync(harness, `
const fs = require('node:fs'), crypto = require('node:crypto');
let copies = 0, cloneMs = 0, rejectWrite = false;
const clone = global.structuredClone;
global.structuredClone = function(value, options) {
  const start = performance.now(); const result = clone(value, options);
  if (value && value.users && value.messages && value.settings) { copies++; cloneMs += performance.now() - start; }
  return result;
};
const rename = fs.renameSync;
fs.renameSync = function(source, target) {
  if (rejectWrite && (target === process.env.DB_FILE || target.startsWith(process.env.DATABASE_RECOVERY_DIR))) throw Error('Synthetic durable write failure');
  return rename.apply(this, arguments);
};
const seed = fs.readFileSync(${JSON.stringify(path.join(root, 'fixture.json'))}, 'utf8');
const encoded = Buffer.from(seed).toString('base64');
const chunks = [['chunk_index','data']]; for (let offset=0; offset<encoded.length; offset+=40000) chunks.push([chunks.length-1, encoded.slice(offset,offset+40000)]);
const realFetch = global.fetch;
global.fetch = async function(url, init) {
  const target = String(url);
  if (target.startsWith('http://127.0.0.1:')) return realFetch(url, init);
  if (target === 'https://oauth2.googleapis.com/token') return Response.json({access_token:'synthetic',expires_in:3600});
  if (target.startsWith('https://sheets.googleapis.com/')) {
    if (init?.method && init.method !== 'GET') return Response.json({error:'Synthetic mirror outage'}, {status:503});
    if (target.includes('values:batchGet')) return Response.json({valueRanges:[{values:[['key','value'],['schema_version',14],['data_present','true'],['sync_state','ready'],['revision',1],['task_workflows_sha256',crypto.createHash('sha256').update('[]').digest('hex')]]},{values:chunks}]});
    return Response.json({sheets:[{properties:{title:'meta',sheetId:1}},{properties:{title:'snapshot',sheetId:2}}]});
  }
  throw Error('Non-mock network blocked');
};
const runtime = require(${JSON.stringify(bundle)});
process.on('message', message => {
  if (message.kind === 'metrics') { process.send({copies,cloneMs}); return; }
  if (message.kind === 'reset') { copies=0;cloneMs=0;process.send({ok:true}); return; }
  if (message.kind === 'persisted') {
    const dir=process.env.DATABASE_RECOVERY_DIR;
    const files=fs.existsSync(dir)?fs.readdirSync(dir).filter(n=>/^recovery-.*\\.json$/.test(n)).sort().reverse():[];
    const state=files.length?JSON.parse(fs.readFileSync(require('node:path').join(dir,files[0]),'utf8')).state:JSON.parse(fs.readFileSync(process.env.DB_FILE,'utf8'));
    let entries = state.settings.telegramInbox.filter(entry => entry.updateId >= 10000);
    if (process.env.TELEGRAM_INBOX_SQLITE_PATH) {
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.env.TELEGRAM_INBOX_SQLITE_PATH, { readOnly: true });
      try {
        entries = db.prepare('SELECT entry FROM inbox WHERE id >= 10000').all().map(row => JSON.parse(row.entry));
      } finally {
        db.close();
      }
    }
    process.send({entries,messages:state.messages.u.length}); return;
  }
  if (message.kind === 'integrity') {
    const before=runtime.loadDatabase(); const detached=runtime.loadDatabase(); detached.users[0].realName='LEAK';
    const isolated=runtime.loadDatabase().users[0].realName===before.users[0].realName;
    rejectWrite=true; let rejected=false;
    try {runtime.mutateDatabaseAtomically(s=>{s.users[0].realName='NOT COMMITTED';});} catch {rejected=true;} finally {rejectWrite=false;}
    process.send({isolated,rejected,unchanged:JSON.stringify(runtime.loadDatabase())===JSON.stringify(before)});
  }
});
`);
  const env = { ...process.env,
    HTTP_PROXY: '', HTTPS_PROXY: '', NODE_OPTIONS: '', NODE_ENV: 'production', ALLOW_LOCAL_PREVIEW: 'false', PORT: String(port),
    DB_FILE: path.join(directory, 'database.json'), DATABASE_RECOVERY_DIR: path.join(directory, 'recovery'),
    SESSION_FILE: path.join(directory, 'sessions.json'), CHAT_PANEL_FILE: path.join(directory, 'panels.json'),
    SESSION_SECRET: 'synthetic-latency-secret-at-least-32-characters', TELEGRAM_BOT_TOKEN: 'synthetic-token', BOT_TOKEN: '',
    TELEGRAM_API_BASE: `http://127.0.0.1:${telegram.address().port}`, TELEGRAM_UPDATE_MODE: 'webhook', TELEGRAM_WEBHOOK_SECRET: 'synthetic-secret',
    TELEGRAM_INBOX_SQLITE_PATH: sqlite ? path.join(directory, 'inbox.sqlite') : '',
    TELEGRAM_INBOX_POLL_INTERVAL_MS: '250', TELEGRAM_INBOX_AWAIT_PROCESSING: 'false', ADMIN_TELEGRAM_IDS: '100',
    BACKGROUND_SCHEDULERS_ENABLED: 'false', GOOGLE_SHEETS_DATABASE_ENABLED: mode === 'sheets' ? 'true' : 'false',
    GOOGLE_SHEETS_DATABASE_SPREADSHEET_ID: 'synthetic', GOOGLE_SHEETS_SPREADSHEET_ID: '', GOOGLE_CALENDAR_ID: '',
    GOOGLE_SERVICE_ACCOUNT_FILE: path.join(root, 'credentials.json'),
  };
  const startChild = (overrides = {}) => fork(harness, [], { cwd: process.cwd(), silent: true, env: { ...env, ...overrides } });
  const app = startChild();
  let logs = ''; app.stdout.on('data', data => { logs += data; }); app.stderr.on('data', data => { logs += data; });
  const ipc = message => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { app.off('message', receive); reject(Error(`IPC timeout: ${message.kind}: ${logs.slice(-800)}`)); }, 10000);
    function receive(value) { clearTimeout(timer); resolve(value); }
    app.once('message', receive); app.send(message);
  });
  const waitFor = async predicate => { for (let i=0;i<200;i++) { if (await predicate()) return; await sleep(50); } throw Error(`Timed out: ${logs.slice(-1000)}`); };
  try {
    await waitFor(async () => { assert.equal(app.exitCode, null, logs); try { return (await fetch(`http://127.0.0.1:${port}/api/health/live`)).ok; } catch { return false; } });
    await sleep(1000); await ipc({ kind: 'reset' }); await sleep(1100);
    const idle = await ipc({ kind: 'metrics' });
    await ipc({ kind: 'reset' });
    const times = [];
    for (let i=0;i<3;i++) {
      const start = performance.now(), sends = calls.filter(c=>c.method===replyMethod).length;
      const response = await fetch(`http://127.0.0.1:${port}/api/telegram-webhook`, { method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':'synthetic-secret'},body:JSON.stringify({update_id:10000+i,message:{message_id:10000+i,chat:{id:200,type:'private'},from:{id:200,username:'synthetic'},text:commandText}}) });
      assert.equal(response.status,200); await response.json();
      await waitFor(()=>calls.filter(c=>c.method===replyMethod).length>sends);
      times.push(Math.round(calls.filter(c=>c.method===replyMethod).at(-1).at-start));
      await waitFor(async ()=>(await ipc({kind:'persisted'})).entries.find(e=>e.updateId===10000+i)?.status==='completed');
    }
    const command = await ipc({kind:'metrics'});
    if (!label.startsWith('baseline')) {
      assert.equal(idle.copies,0,'Idle inbox must not copy whole state');
      delayDeletion=true;
      const sendCount=calls.filter(c=>c.method===replyMethod).length;
      const update={update_id:10003,message:{message_id:10003,chat:{id:200,type:'private'},from:{id:200,username:'synthetic'},text:commandText}};
      const post=()=>fetch(`http://127.0.0.1:${port}/api/telegram-webhook`,{method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':'synthetic-secret'},body:JSON.stringify(update)}).then(r=>r.json());
      await post(); await waitFor(()=>held.length>0);
      await waitFor(()=>calls.filter(c=>c.method===replyMethod).length>sendCount);
      await waitFor(async ()=>(await ipc({kind:'persisted'})).entries.find(e=>e.updateId===10003)?.status==='completed');
      assert.equal((await post()).duplicate,true); await sleep(300);
      assert.equal(calls.filter(c=>c.method===replyMethod).length,sendCount+1,'Duplicate must not reply twice');
      delayDeletion=false; held.splice(0).forEach(reply=>reply()); await sleep(200);
      const integrity=await ipc({kind:'integrity'}); assert.deepEqual(integrity,{isolated:true,rejected:true,unchanged:true});
    }
    if (sqlite) {
      const stopped = once(app, 'exit');
      app.kill();
      await stopped;

      async function exitCode(overrides) {
        const child = spawn(process.execPath, [harness], { cwd: process.cwd(), env: { ...env, ...overrides }, stdio: 'ignore', timeout: 30_000 });
        const [code] = await once(child, 'exit');
        return code;
      }
      assert.equal(await exitCode({ TELEGRAM_INBOX_SQLITE_PATH: '' }), 1, 'Missing SQLite path must fail closed');
      assert.equal(await exitCode({ TELEGRAM_INBOX_SQLITE_EXPORT_ONLY: 'true' }), 0, 'Offline export must succeed');
      const recovery = fs.readdirSync(env.DATABASE_RECOVERY_DIR).filter(name => name.startsWith('recovery-')).sort().at(-1);
      const restored = JSON.parse(fs.readFileSync(path.join(env.DATABASE_RECOVERY_DIR, recovery), 'utf8')).state.settings;
      assert.equal(restored.telegramInboxStoreId, undefined);
      assert.equal(restored.telegramInbox.length, fixture.settings.telegramInbox.length + 4);
      for (const updateId of [10000, 10001, 10002, 10003]) {
        assert.equal(restored.telegramInbox.find(entry => entry.updateId === updateId)?.status, 'completed');
      }
    }
    return {label,mode,stateBytes:Buffer.byteLength(JSON.stringify(fixture)),idle,command,replyRequestMs:times};
  } finally {
    delayDeletion=false;held.splice(0).forEach(reply=>reply());
    if (app.exitCode===null && app.signalCode===null) {const exit=once(app,'exit');app.kill();await exit;}
    await new Promise(resolve=>telegram.close(resolve));
  }
}
try {
  const results=[];
  if (baseline) results.push(await run(baseline,'sheets','baseline-sheets'));
  results.push(await run(path.resolve('dist/server.cjs'),'sheets','candidate-sheets'));
  results.push(await run(path.resolve('dist/server.cjs'),'local','candidate-local'));
  results.push(await run(path.resolve('dist/server.cjs'),'sheets','candidate-sqlite',true));
  console.log(JSON.stringify({passed:true,testedCommand:commandText,scope:'isolated synthetic mock; request arrival at Telegram mock, not native delivery',results},null,2));
} finally {
  assert.ok(path.resolve(root).startsWith(path.join(path.resolve(os.tmpdir()), 'megabot-latency-')));
  fs.rmSync(root,{recursive:true,force:true});
}
