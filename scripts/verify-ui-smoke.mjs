import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { build } from 'esbuild';
import { resolve } from 'node:path';

assert.ok(process.env.npm_execpath, 'Run through npm run verify:ui');
mkdirSync('output/playwright', { recursive: true });
const session = `ci-${process.pid}`;
const cases = ['setup-duration', 'release', 'ui-hotfix', 'telegram-invite', 'faculty-catalog', 'faculty-queue', 'faculty-queue-epoch', 'faculty-editor-epoch', 'scope-boot', 'core-mutation-epoch', 'miniapp-mutation-epoch', 'faculty-shell', 'faculty-task-list', 'faculty-task-card', 'faculty-task-card-epoch', 'faculty-onboarding', 'faculty-profile', 'faculty-access', 'faculty-access-queue', 'faculty-access-queue-epoch'];
cases.push('faculty-task-batch');
cases.push('faculty-task-control');
cases.push('faculty-task-calendar');
cases.push('telegram-loader');
const selected = process.argv.slice(2);
assert.ok(selected.every(name => cases.includes(name)), 'Unknown UI smoke case');
function cli(args) {
  return execFileSync(process.execPath, [process.env.npm_execpath, 'exec', '--yes', '--package=@playwright/cli@0.1.22', '--', 'playwright-cli', `-s=${session}`, ...args], { encoding: 'utf8', timeout: 240_000, maxBuffer: 4 * 1024 * 1024 });
}
// Frontend preview only: never start server.ts or load production credentials.
const preview = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '15173', '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'] });
let previewLog = '';
preview.stdout.on('data', chunk => { previewLog += chunk; });
preview.stderr.on('data', chunk => { previewLog += chunk; });
try {
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    assert.equal(preview.exitCode, null, previewLog);
    try { ready = (await fetch('http://127.0.0.1:15173', { signal: AbortSignal.timeout(500) })).ok; } catch { /* Not listening yet. */ }
    if (ready && previewLog.includes('http://127.0.0.1:15173')) break;
    ready = false;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.ok(ready, `Preview unavailable: ${previewLog}`);
  if (!selected.length || selected.includes('miniapp-mutation-epoch')) {
    execFileSync(process.execPath, ['node_modules/esbuild/bin/esbuild', 'scripts/fixtures/miniapp-mutation-epoch.tsx', '--bundle', '--platform=browser', '--format=iife', '--define:process.env.NODE_ENV="production"', '--outfile=output/playwright/miniapp-epoch.js'], { stdio: 'pipe' });
  }
  if (!selected.length || selected.includes('core-mutation-epoch')) {
    await build({ entryPoints: ['scripts/fixtures/core-mutation-epoch.tsx'], bundle: true, platform: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"production"' }, outfile: 'output/playwright/core-epoch.js',
      plugins: [{ name: 'test-core-callback-consumer', setup(builder) {
        builder.onResolve({ filter: /^\.\/components\/MiniApp$/ }, () => ({ path: resolve('scripts/fixtures/core-mutation-probe.tsx') }));
      } }],
    });
  }
  if (!selected.length || selected.includes('faculty-queue-epoch')) {
    execFileSync(process.execPath, ['node_modules/esbuild/bin/esbuild', 'scripts/fixtures/faculty-queue-epoch.tsx', '--bundle', '--platform=browser', '--format=iife', '--define:process.env.NODE_ENV="production"', '--outfile=output/playwright/queue-epoch.js'], { stdio: 'pipe' });
  }
  // Dedicated synthetic CI profile, also usable in a disposable root container.
  if (!selected.length || selected.includes('faculty-access-queue-epoch')) {
    execFileSync(process.execPath, ['node_modules/esbuild/bin/esbuild', 'scripts/fixtures/faculty-access-queue-epoch.tsx', '--bundle', '--platform=browser', '--format=iife', '--define:process.env.NODE_ENV="production"', '--outfile=output/playwright/access-epoch.js'], { stdio: 'pipe' });
  }
  if (!selected.length || selected.includes('faculty-editor-epoch')) {
    execFileSync(process.execPath, ['node_modules/esbuild/bin/esbuild', 'scripts/fixtures/faculty-editor-epoch.tsx', '--bundle', '--platform=browser', '--format=iife', '--define:process.env.NODE_ENV="production"', '--outfile=output/playwright/editor-epoch.js'], { stdio: 'pipe' });
  }
  if (!selected.length || selected.includes('faculty-task-card-epoch') || selected.includes('faculty-task-batch') || selected.includes('faculty-task-control') || selected.includes('faculty-task-calendar')) {
    await build({ entryPoints: ['scripts/fixtures/faculty-task-card-epoch.tsx'], bundle: true, platform: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"production"' }, outfile: 'output/playwright/task-card-epoch.js' });
  }
  for (const name of selected.length ? selected : cases) {
    // Each case owns its browser state, including unsaved-form dialogs.
    cli(['open', 'about:blank', '--config', 'scripts/playwright-ci.json']);
    const output = cli(['run-code', '--filename', name === 'ui-hotfix' ? 'scripts/verify-ui-hotfix.js' : `scripts/verify-${name}-ui.js`]);
    writeFileSync(`output/playwright/${name}-ci.log`, output);
    // CLI can report a browser exception while returning exit 0. Require success proof.
    assert.ok(output.includes('"passed":true') && !output.includes('### Error'), `${name} browser smoke failed; see output/playwright/${name}-ci.log`);
    cli(['close']);
  }
  console.log(`UI smoke passed: ${(selected.length ? selected : cases).join(', ')}; synthetic API only.`);
} finally {
  try { cli(['close']); } catch { /* Preserve the original failure. */ }
  if (preview.exitCode === null && preview.signalCode === null) {
    const closed = once(preview, 'close');
    preview.kill();
    await closed;
  }
}
