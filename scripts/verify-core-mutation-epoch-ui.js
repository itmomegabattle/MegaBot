async page => {
  await page.route('**/core-epoch.js', route => route.fulfill({ path: 'output/playwright/core-epoch.js', contentType: 'application/javascript' }));
  await page.route('**/core-epoch-test', route => route.fulfill({ body: '<div id="root"></div><script src="/core-epoch.js"></script>', contentType: 'text/html' }));
  await page.addInitScript(() => {
    window.Telegram = { WebApp: { initData: 'synthetic', ready() {}, expand() {} } };
    const now = Date.now; window.clockOffset = 0; Date.now = () => now() + window.clockOffset;
    const originalFetch = window.fetch;
    window.pendingMutations = []; window.mutationCount = 0; window.holdMutations = true;
    window.fetch = (url, init) => {
      if (init?.method === 'POST' && !String(url).includes('/user/get-or-create')) {
        window.mutationCount++;
        if (window.holdMutations) return new Promise((resolve, reject) => window.pendingMutations.push({ resolve, reject }));
        return Promise.resolve(new Response(JSON.stringify({ success: true }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        }));
      }
      return originalFetch(url, init);
    };
  });
  const user = { id: 'A', username: '@synthetic', realName: 'Synthetic Actor', role: 'admin', active: true, registered: true };
  let scope = 'core', denied = false, reads = 0, holdState = false, releaseState, stateStarted;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/user/get-or-create') return route.fulfill({ json: { success: true, scope, user: scope === 'core' ? user : { ...user, role: 'faculty_helper', facultyId: 'f' } } });
    if (path === '/api/state') {
      reads++;
      const isDenied = denied;
      if (holdState && !isDenied) await new Promise(resolve => { releaseState = resolve; stateStarted(); });
      return route.fulfill({ status: isDenied ? 401 : 200, json: isDenied ? {} : { users: [user], tasks: [], faculties: [], meetings: [] } });
    }
    if (path === '/api/faculty/me') return route.fulfill({ json: { user: { ...user, role: 'faculty_helper', facultyId: 'f', competencies: [], primaryCompetency: '' } } });
    if (path === '/api/faculty/catalog') return route.fulfill({ json: { faculties: [{ id: 'f', name: 'Факультет' }], roles: [] } });
    return route.fulfill({ json: { tasks: [] } });
  });
  await page.goto('http://127.0.0.1:15173/core-epoch-test');
  await page.getByRole('heading', { name: 'Core probe A', exact: true }).waitFor();
  const commands = [
    ['onSaveAvailability', ['2026-10-26', {}, [], false, 0]],
    ['onScheduleMeeting', [{ title: 'PRIVATE OLD TITLE', kind: 'meeting' }]],
    ['onCreateTask', [{ title: 'PRIVATE OLD TASK' }]],
    ['onReleaseTask', ['task']], ['onClaimTask', ['task']],
    ['onRenameAvailabilityWeek', [0, '2026-10-26', 'Old', 'Old']], ['onCompleteTask', ['task']],
  ];
  const begin = () => page.evaluate(commands => {
    window.retainedProbe = window.coreProbe;
    window.results = [];
    window.work = Promise.all(commands.map(async ([name, args]) => { const result = await window.retainedProbe[name](...args); window.results.push({ name, result: result ?? null }); }));
  }, commands);
  const changeSession = async nextScope => {
    denied = true;
    await page.evaluate(() => { window.clockOffset += 20_000; window.dispatchEvent(new Event('focus')); });
    await page.getByRole('heading', { name: 'Сессия закончилась', exact: true }).waitFor();
    scope = nextScope; denied = false;
    await page.getByRole('button', { name: 'Повторить', exact: true }).click();
    await page.getByRole('heading', { name: nextScope === 'core' ? 'Core probe A' : 'Мои задачи', exact: true }).waitFor();
  };
  // Same identity after a new login must still invalidate every old callback.
  await begin();
  await page.waitForFunction(() => window.pendingMutations.length === 7);
  await changeSession('core');
  let beforeReads = reads;
  await page.evaluate(async () => {
    for (const pending of window.pendingMutations.splice(0)) pending.resolve(new Response(JSON.stringify({ success: true }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    }));
    await window.work;
  });
  if (reads !== beforeReads || await page.getByRole('status').count() || await page.getByRole('alert').count()) throw new Error('Old mutation refreshed/toasted after actor ABA');
  if (await page.evaluate(() => window.results.length !== 7 || window.results.some(item => item.result === true))) throw new Error('Old mutation returned success');
  const beforeStale = await page.evaluate(() => window.mutationCount);
  await page.evaluate(async commands => {
    for (const [name, args] of commands) await window.retainedProbe[name](...args);
    await window.retainedProbe.onRefreshState();
  }, commands);
  if (reads !== beforeReads || await page.evaluate(() => window.mutationCount) !== beforeStale) throw new Error('Stale callback started request');
  // Current callbacks still work; no production sender or server is running.
  await page.evaluate(async commands => {
    window.holdMutations = false; window.currentResults = [];
    for (const [name, args] of commands) window.currentResults.push(await window.coreProbe[name](...args) ?? null);
    window.holdMutations = true;
  }, commands);
  const currentResults = await page.evaluate(() => window.currentResults);
  if (currentResults.filter(value => value === true).length !== 6) {
    throw new Error(`Current callbacks no longer succeed: ${JSON.stringify(Object.fromEntries(commands.map(([name], index) => [name, currentResults[index]])))}`);
  }
  // Also invalidate during the follow-up refresh, after a confirmed mutation.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const refreshStarted = new Promise(resolve => { stateStarted = resolve; });
  holdState = true;
  await page.evaluate(() => {
    window.holdMutations = false;
    window.postRefreshWork = window.coreProbe.onScheduleMeeting({ title: 'PRIVATE REFRESH TITLE', kind: 'meeting' });
  });
  await refreshStarted;
  holdState = false;
  await changeSession('core');
  beforeReads = reads;
  releaseState();
  if (await page.evaluate(() => window.postRefreshWork)) throw new Error('Mutation returned success after its refresh lost ownership');
  if (reads !== beforeReads || await page.getByRole('status').count()) throw new Error('Post-refresh continuation affected new session');
  await page.evaluate(() => { window.holdMutations = true; });
  // A transport error after a scope change must not retry under the new cookie.
  await begin();
  await page.waitForFunction(() => window.pendingMutations.length === 7);
  await changeSession('faculty');
  beforeReads = reads;
  const beforeReject = await page.evaluate(() => window.mutationCount);
  await page.evaluate(async () => {
    for (const pending of window.pendingMutations.splice(0)) pending.reject(new Error('Synthetic late transport failure'));
    await window.work;
  });
  if (reads !== beforeReads || await page.evaluate(() => window.mutationCount) !== beforeReject) throw new Error('Late failure retried/refreshed under new session');
  if (await page.evaluate(() => window.results.some(item => item.result === true))) throw new Error('Late failure returned success');
  await page.getByRole('heading', { name: 'Мои задачи', exact: true }).waitFor();
  return { passed: true, guardedCallbacks: 7, actorABA: true, staleInvocations: true, lateTransportRetryBlocked: true, postRefreshOwnership: true, currentPositive: true };
}
