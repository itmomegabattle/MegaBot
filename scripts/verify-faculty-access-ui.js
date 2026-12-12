async page => {
  await page.addInitScript(() => {
    window.Telegram = { WebApp: { initData: 'synthetic-faculty-access', ready() {}, expand() {}, close() {} } };
    const original = window.fetch;
    window.__accessResponses = 0;
    window.fetch = (url, init) => init?.method === 'POST' && String(url).startsWith('/api/faculty/access-change')
      ? original(url, { ...init, signal: undefined }).then(response => { window.__accessResponses++; return response; }) : original(url, init);
  });
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '', contentType: 'application/javascript' }));
  const user = { id: 'faculty', role: 'faculty_helper', active: true, registered: true, realName: 'Тестовый Участник', username: '@faculty', facultyId: 'f1', competencies: ['Световик'], primaryCompetency: 'Световик' };
  let records = [], mode = 'ready', ownReads = 0, creates = 0, cancels = 0;
  const writes = [];
  let release, entered;
  const held = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/user/get-or-create') return route.fulfill({ json: { scope: 'faculty', user } });
    if (path === '/api/auth/logout') return route.fulfill({ json: { success: true } });
    if (path === '/api/faculty/me') return route.fulfill({ json: { user } });
    if (path === '/api/faculty/my-tasks') return route.fulfill({ json: { tasks: [] } });
    if (path === '/api/faculty/catalog') return route.fulfill({ json: { faculties: [{ id: 'f1', name: 'Первый факультет' }, { id: 'f2', name: 'Второй факультет' }], roles: [{ id: 'light', label: 'Световик' }, { id: 'sound', label: 'Звукарь' }] } });
    if (path === '/api/faculty/access-changes') { ownReads++; return route.fulfill({ status: mode === 'deny' ? 401 : mode === 'load-error' ? 503 : 200, json: { initialized: true, requests: records, total: records.length } }); }
    if (path === '/api/faculty/access-change' || path === '/api/faculty/access-change/cancel') {
      const body = route.request().postDataJSON(), key = route.request().headers()['idempotency-key'];
      writes.push({ path, body, key });
      if (!key || ['userId', 'role', 'requesterId', 'telegramId'].some(field => field in body)) throw new Error('Mutation contains authority fields');
      if (mode === 'hold') { entered(); await held; return route.fulfill({ json: { success: true } }); }
      if (mode === 'conflict') return route.fulfill({ status: 409, json: {} });
      if (path.endsWith('/cancel')) {
        cancels++;
        records = records.map(item => ({ ...item, status: 'cancelled', version: 2 }));
        return route.fulfill({ status: cancels === 1 ? 503 : 200, json: { success: true } });
      }
      creates++;
      records = [{ id: 'own_request', version: 1, status: 'pending', faculty: { name: 'Второй факультет' }, role: { label: 'Звукарь' } }];
      return route.fulfill({ status: creates === 1 ? 503 : 200, json: { success: true } });
    }
    throw new Error(`Unexpected faculty request: ${path}`);
  });
  async function openForm() {
    await page.goto('http://127.0.0.1:15173/?tab=team');
    await page.getByRole('heading', { name: 'Мои задачи', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Профиль', exact: true }).click();
    await page.getByRole('button', { name: 'Запросить изменение', exact: true }).click();
    await page.getByLabel('Новый факультет', { exact: true }).selectOption('f2');
    await page.getByLabel('Новая основная роль', { exact: true }).selectOption('sound');
  }
  await openForm();
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 1100 });
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle('dark-theme', dark), dark);
      await page.waitForFunction(width => innerWidth === width && document.documentElement.scrollWidth <= width + 1, width, { timeout: 3_000 })
        .catch(error => { throw new Error(`Access form overflow at ${width}px`, { cause: error }); });
      await page.getByRole('form', { name: 'Запрос изменения факультета и роли' }).screenshot({ path: `output/playwright/faculty-access-${width}-${dark}.png`, animations: 'disabled' });
    }
  }
  await page.getByRole('button', { name: 'Отправить запрос', exact: true }).click();
  await page.getByRole('button', { name: 'Повторить действие', exact: true }).waitFor();
  if (!await page.getByLabel('Новый факультет', { exact: true }).isDisabled()) throw new Error('Unknown create allows body editing');
  await page.getByRole('button', { name: 'Повторить действие', exact: true }).click();
  await page.getByText('На рассмотрении', { exact: true }).waitFor();
  if (JSON.stringify(writes[0]) !== JSON.stringify(writes[1]) || await page.getByRole('button', { name: 'Запросить изменение', exact: true }).count()) throw new Error('Create retry differs or duplicate request is available');
  await page.getByText('Световик', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Отменить запрос', exact: true }).click();
  await page.getByRole('button', { name: 'Повторить действие', exact: true }).click();
  await page.getByText('Отменён', { exact: true }).waitFor();
  if (JSON.stringify(writes[2]) !== JSON.stringify(writes[3])) throw new Error('Cancel retry differs');
  mode = 'conflict';
  await page.getByRole('button', { name: 'Запросить изменение', exact: true }).click();
  await page.getByRole('button', { name: 'Отправить запрос', exact: true }).click();
  await page.getByRole('button', { name: 'Обновить после конфликта', exact: true }).waitFor();
  mode = 'load-error';
  await page.getByRole('button', { name: 'Обновить после конфликта', exact: true }).click();
  await page.getByRole('button', { name: 'Повторить загрузку запросов', exact: true }).waitFor();
  if (await page.getByText('Отменён', { exact: true }).count()) throw new Error('Load failure retains old requests');
  mode = 'deny';
  await page.getByRole('button', { name: 'Повторить загрузку запросов', exact: true }).click();
  await page.getByRole('heading', { name: 'Доступ изменился', exact: true }).waitFor();
  if (await page.getByText(user.realName, { exact: true }).count()) throw new Error('Denied request read retains private profile');
  mode = 'hold'; records = [];
  await openForm();
  const beforeResponses = await page.evaluate(() => window.__accessResponses);
  await page.getByRole('button', { name: 'Отправить запрос', exact: true }).click();
  await started;
  await page.getByRole('button', { name: 'Выйти из аккаунта', exact: true }).click();
  await page.getByRole('heading', { name: 'Вы вышли из аккаунта', exact: true }).waitFor();
  const beforeReads = ownReads;
  release();
  await page.waitForFunction(count => window.__accessResponses === count + 1, beforeResponses);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.getByRole('heading', { name: 'Вы вышли из аккаунта', exact: true }).waitFor();
  if (ownReads !== beforeReads) throw new Error('Late request response refreshed old actor');
  return { passed: true, createRetry: true, cancelRetry: true, conflict: true, readFailure: true, denied: true, lateLogout: true };
}
