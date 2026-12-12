// Actual App with intercepted login/state; no server, credentials or real Telegram.
async page => {
  await page.route('https://scope-boot.test/**', async route => {
    const url = new URL(route.request().url());
    const response = await route.fetch({ url: `http://127.0.0.1:15173${url.pathname}${url.search}` });
    return route.fulfill({ response });
  });
  await page.addInitScript(() => {
    window.Telegram = { WebApp: { initData: location.hostname === 'scope-boot.test' ? '' : 'synthetic-signed-context', ready() {}, expand() {} } };
    const now = Date.now;
    window.clockOffset = 0;
    Date.now = () => now() + window.clockOffset;
  });
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '', contentType: 'application/javascript' }));
  const coreUser = { id: 'core', username: '@core', realName: 'Core Member', role: 'admin', registered: true, active: true };
  const facultyUser = { ...coreUser, role: 'faculty_helper', facultyId: 'f', primaryCompetency: 'Световик', competencies: ['Световик'] };
  let scope = 'faculty', stateReads = 0, stateMode = 'ok', releaseHeld, heldStarted;
  const coreState = { users: [coreUser], faculties: [], competencies: [], facultyCompetencies: [], tasks: [], meetings: [], events: [], availabilities: {}, messages: {}, settings: { availabilityWeekCount: 2 } };
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/me') return route.fulfill({ json: { scope, user: scope === 'faculty' ? facultyUser : coreUser } });
    if (path === '/api/faculty/registration') return route.fulfill({ json: { application: null } });
    if (path === '/api/faculty/me') return route.fulfill({ json: { user: facultyUser } });
    if (path === '/api/faculty/my-tasks') return route.fulfill({ json: { tasks: [] } });
    if (path === '/api/faculty/catalog') return route.fulfill({ json: { faculties: [{ id: 'f', name: 'Факультет' }], roles: [] } });
    if (path === '/api/user/get-or-create') return route.fulfill({ json: {
      success: true, scope, user: scope === 'faculty' ? facultyUser : coreUser,
      error: scope === 'core' ? undefined : 'Synthetic restricted scope',
    } });
    if (path === '/api/state') {
      stateReads++;
      if (stateMode === 'hold') {
        await new Promise(resolve => { releaseHeld = resolve; heldStarted(); });
        return route.fulfill({ json: coreState });
      }
      if (stateMode !== 'ok') return route.fulfill({ status: Number(stateMode), json: { error: 'Synthetic denied' } });
      return route.fulfill({ json: coreState });
    }
    return route.fulfill({ json: { success: true } });
  });
  for (const restricted of ['faculty', 'onboarding', 'unexpected']) {
    scope = restricted;
    await page.goto('http://127.0.0.1:15173/?tab=team');
    if (restricted === 'unexpected') await page.getByRole('heading', { name: 'Сервис временно недоступен', exact: true }).waitFor();
    else if (restricted === 'faculty') await page.getByRole('heading', { name: 'Мои задачи', exact: true }).waitFor();
    else await page.getByRole('heading', { name: 'Регистрация участника', exact: true }).waitFor();
    if (stateReads !== 0 || await page.getByRole('button', { name: 'Команда', exact: true }).count()) throw new Error('Restricted scope requested/mounted core state');
  }
  scope = 'core';
  await page.goto('http://127.0.0.1:15173/?tab=team');
  await page.getByRole('button', { name: 'Команда', exact: true }).waitFor();
  if (stateReads !== 1) throw new Error('Core boot did not load state exactly once');
  for (const restricted of ['faculty', 'onboarding', 'unexpected']) {
    scope = restricted;
    await page.goto('https://scope-boot.test/?tab=team');
    await page.getByRole('heading', { name: restricted === 'unexpected' ? 'Нет доступа' : restricted === 'faculty' ? 'Мои задачи' : 'Регистрация участника', exact: true }).waitFor();
    if (stateReads !== 1) throw new Error('Cookie-only restricted boot requested core state');
  }
  scope = 'core';
  await page.goto('https://scope-boot.test/?tab=team');
  await page.getByRole('button', { name: 'Команда', exact: true }).waitFor();
  if (stateReads !== 2) throw new Error('Cookie-only core boot did not load state');
  const backgroundRefresh = () => page.evaluate(() => { window.clockOffset += 20_000; window.dispatchEvent(new Event('focus')); });
  for (const status of ['401', '403']) {
    scope = 'core'; stateMode = 'ok';
    await page.goto('https://scope-boot.test/?tab=team');
    await page.getByRole('button', { name: 'Команда', exact: true }).waitFor();
    const started = new Promise(resolve => { heldStarted = resolve; });
    stateMode = 'hold';
    await backgroundRefresh();
    await started;
    await page.evaluate(mode => {
      window.storageFailures = 0;
      Object.defineProperty(window, 'sessionStorage', { configurable: true, get() {
        if (mode === '401') { window.storageFailures++; throw new DOMException('Synthetic blocked storage', 'SecurityError'); }
        return { length: 1, key() { window.storageFailures++; throw new Error('Synthetic key failure'); } };
      } });
    }, status);
    stateMode = status;
    await backgroundRefresh();
    await page.getByRole('heading', { name: status === '401' ? 'Сессия закончилась' : 'Нет доступа', exact: true }).waitFor();
    if (await page.evaluate(() => window.storageFailures) !== 1) throw new Error('Storage failure path was not exercised');
    if (await page.getByRole('button', { name: 'Команда', exact: true }).count()) throw new Error('Denied refresh retained core UI');
    scope = 'faculty';
    await page.getByRole('button', { name: 'Повторить', exact: true }).click();
    await page.getByRole('heading', { name: 'Мои задачи', exact: true }).waitFor();
    const readsBeforeLateResponse = stateReads;
    const lateResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/state' && response.status() === 200);
    releaseHeld();
    await (await lateResponse).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (stateReads !== readsBeforeLateResponse || await page.getByRole('button', { name: 'Команда', exact: true }).count()) throw new Error('Late core response crossed reauthentication epoch');
    await page.getByRole('heading', { name: 'Мои задачи', exact: true }).waitFor();
  }
  return { passed: true, restricted: ['faculty', 'onboarding', 'unexpected'], backgroundDenials: [401, 403], lateCoreResponseIgnored: true, stateReads };
}
