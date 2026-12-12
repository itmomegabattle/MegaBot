async page => {
  await page.addInitScript(() => {
    window.Telegram = { WebApp: { initData: 'synthetic-profile', ready() {}, expand() {}, close() {} } };
    const original = window.fetch;
    window.__profilePatchResponses = 0;
    window.fetch = (url, init) => init?.method === 'PATCH' ? original(url, { ...init, signal: undefined }).then(response => { window.__profilePatchResponses++; return response; }) : original(url, init);
  });
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '', contentType: 'application/javascript' }));
  const user = { id: 'faculty', role: 'faculty_helper', registered: true, active: true, realName: 'Первый Участник', username: '@faculty', facultyId: 'f', competencies: ['Световик'], primaryCompetency: 'Световик' };
  let mode = 'retry', profileReads = 0;
  const writes = [];
  let release, started;
  const held = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/user/get-or-create') return route.fulfill({ json: { scope: 'faculty', user } });
    if (path === '/api/auth/logout') return route.fulfill({ json: { success: true } });
    if (path === '/api/faculty/me' && route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON(), key = route.request().headers()['idempotency-key'];
      writes.push({ body, key });
      if (Object.keys(body).sort().join(',') !== 'expectedRealName,realName' || !key) throw new Error('Unexpected profile mutation fields');
      if (mode === 'hold') { started(); await held; return route.fulfill({ json: { success: true } }); }
      if (mode === 'deny') return route.fulfill({ status: 403, json: {} });
      if (mode === 'conflict') return route.fulfill({ status: 409, json: {} });
      if (mode === 'invalid') return route.fulfill({ status: 400, json: {} });
      if (writes.length === 1) { user.realName = body.realName.trim(); return route.fulfill({ status: 503, json: {} }); }
      user.realName = body.realName.trim();
      return route.fulfill({ json: { success: true } });
    }
    if (path === '/api/faculty/me') { profileReads++; return route.fulfill({ json: { user } }); }
    if (path === '/api/faculty/my-tasks') return route.fulfill({ json: { tasks: [] } });
    if (path === '/api/faculty/catalog') return route.fulfill({ json: { faculties: [{ id: 'f', name: 'Факультет' }], roles: [] } });
    if (path === '/api/faculty/access-changes') return route.fulfill({ json: { initialized: true, requests: [], total: 0 } });
    throw new Error(`Profile escaped faculty endpoints: ${path}`);
  });
  async function openEditor() {
    await page.goto('http://127.0.0.1:15173/?tab=team');
    await page.getByRole('heading', { name: 'Мои задачи', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Профиль', exact: true }).click();
    await page.getByRole('button', { name: 'Изменить ФИО', exact: true }).click();
  }
  await openEditor();
  await page.getByRole('textbox', { name: 'Фамилия, имя и отчество', exact: true }).fill('Новый Участник');
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle('dark-theme', dark), dark);
      await page.waitForFunction(width => innerWidth === width && document.documentElement.scrollWidth <= width + 1, width, { timeout: 3_000 })
        .catch(error => { throw new Error(`Profile editor overflow at ${width}px`, { cause: error }); });
      await page.screenshot({ path: `output/playwright/faculty-profile-${width}-${dark}.png`, animations: 'disabled' });
    }
  }
  await page.getByRole('button', { name: 'Сохранить ФИО', exact: true }).click();
  await page.getByRole('button', { name: 'Повторить сохранение', exact: true }).waitFor();
  if (!await page.getByRole('textbox').isDisabled()) throw new Error('Uncertain mutation allows body change');
  await page.getByRole('button', { name: 'Повторить сохранение', exact: true }).click();
  await page.getByRole('button', { name: 'Изменить ФИО', exact: true }).waitFor();
  await page.getByText('Новый Участник', { exact: true }).waitFor();
  if (JSON.stringify(writes[0]) !== JSON.stringify(writes[1])) throw new Error('Retry changed key/body');
  mode = 'invalid';
  await page.getByRole('button', { name: 'Изменить ФИО', exact: true }).click();
  await page.getByRole('textbox').fill('Один');
  await page.getByRole('button', { name: 'Сохранить ФИО', exact: true }).click();
  await page.getByText('Проверь ФИО:', { exact: false }).waitFor();
  if (await page.getByRole('textbox').isDisabled()) throw new Error('Definite invalid input cannot be corrected');
  mode = 'conflict';
  await page.getByRole('textbox').fill('Другой Участник');
  await page.getByRole('button', { name: 'Сохранить ФИО', exact: true }).click();
  await page.getByRole('button', { name: 'Обновить профиль', exact: true }).click();
  await page.getByRole('button', { name: 'Изменить ФИО', exact: true }).waitFor();
  mode = 'deny';
  await page.getByRole('button', { name: 'Изменить ФИО', exact: true }).click();
  await page.getByRole('textbox').fill('Другой Участник');
  await page.getByRole('button', { name: 'Сохранить ФИО', exact: true }).click();
  await page.getByRole('heading', { name: 'Доступ изменился', exact: true }).waitFor();
  if (await page.getByRole('textbox').count()) throw new Error('Denied mutation retains editor');
  mode = 'hold';
  await openEditor();
  const readsBefore = profileReads;
  const responsesBefore = await page.evaluate(() => window.__profilePatchResponses);
  await page.getByRole('textbox').fill('Поздний Ответ');
  await page.getByRole('button', { name: 'Сохранить ФИО', exact: true }).click();
  await entered;
  await page.getByRole('button', { name: 'Выйти из аккаунта', exact: true }).click();
  await page.getByRole('heading', { name: 'Вы вышли из аккаунта', exact: true }).waitFor();
  release();
  await page.waitForFunction(count => window.__profilePatchResponses === count + 1, responsesBefore);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.getByRole('heading', { name: 'Вы вышли из аккаунта', exact: true }).waitFor();
  if (profileReads !== readsBefore || await page.getByRole('textbox').count()) throw new Error('Completed late response refreshed/remounted private content');
  return { passed: true, sameKeyRetry: true, invalid: true, conflict: true, denied: true, lateLogout: true };
}
