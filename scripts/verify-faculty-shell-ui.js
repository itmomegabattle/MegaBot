// Real App and faculty shell; every API/Telegram request is synthetic.
async page => {
  await page.addInitScript(() => { window.Telegram = { WebApp: { initData: 'synthetic-faculty', ready() {}, expand() {}, close() {} } }; });
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '', contentType: 'application/javascript' }));
  const user = { id: 'f_user', role: 'faculty_helper', registered: true, active: true, realName: 'Иванова Мария Александровна', username: '@faculty', facultyId: 'f', competencies: ['Световик', 'Хэлпер по постановке'], primaryCompetency: 'Световик' };
  const title = 'Подготовить световую партитуру для факультетского выступления и согласовать финальные акценты';
  let mode = 'ready', coreReads = 0, logoutAttempts = 0, logins = 0;
  const paths = [];
  let releaseLogout;
  const firstLogout = new Promise(resolve => { releaseLogout = resolve; });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    paths.push(path);
    if (path === '/api/user/get-or-create') { logins++; return route.fulfill({ json: { success: false, externalOnly: true, scope: 'faculty', user } }); }
    if (path === '/api/auth/logout') {
      if (route.request().method() !== 'POST') throw new Error('Logout is not a mutation');
      logoutAttempts++;
      if (logoutAttempts === 1) return firstLogout.then(() => route.fulfill({ status: 503, json: {} }));
      return route.fulfill({ status: logoutAttempts === 2 ? 401 : 200, json: { success: true } });
    }
    if (path === '/api/state') { coreReads++; return route.fulfill({ status: 403, json: {} }); }
    if (path === '/api/faculty/me') return route.fulfill({ status: mode === 'denied' ? 403 : 200, json: { user } });
    if (path === '/api/faculty/catalog') return route.fulfill({ json: { faculties: [{ id: 'f', name: 'Факультет информационных технологий и программирования' }], roles: [] } });
    if (path === '/api/faculty/access-changes') return route.fulfill({ json: { initialized: true, requests: [], total: 0 } });
    if (path === '/api/faculty/my-tasks') return route.fulfill({ status: mode === 'error' ? 503 : 200, json: { tasks: mode === 'empty' ? [] : [{ id: 't', title, deadline: '2026-11-02', status: 'assigned' }] } });
    throw new Error(`Unexpected faculty request: ${path}`);
  });
  await page.goto('http://127.0.0.1:15173/?tab=team');
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  if (await page.getByRole('button', { name: 'Задачи', exact: true }).getAttribute('aria-pressed') !== 'true') throw new Error('Faculty did not start on tasks');
  if (coreReads || await page.getByRole('button', { name: 'Команда', exact: true }).count()) throw new Error('Core data/navigation reached faculty');
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle('dark-theme', dark), dark);
      try {
        await page.waitForFunction(width => innerWidth === width && document.documentElement.scrollWidth <= width + 1, width, { timeout: 3_000 });
      } catch (error) {
        const dimensions = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }));
        throw new Error(`Faculty shell overflow at ${width}px: ${JSON.stringify(dimensions)}`, { cause: error });
      }
      await page.screenshot({ path: `output/playwright/faculty-shell-${width}-${dark ? 'dark' : 'light'}.png`, animations: 'disabled' });
    }
  }
  await page.getByRole('button', { name: 'Профиль', exact: true }).click();
  await page.getByRole('heading', { name: 'Мой профиль', exact: true }).waitFor();
  await page.getByText(user.realName, { exact: true }).waitFor();
  await page.getByText('Хэлпер по постановке', { exact: true }).waitFor();
  if (await page.getByRole('textbox').count()) throw new Error('Readonly profile exposes a core editor');
  const loginsBeforeLogout = logins;
  await page.getByRole('button', { name: 'Выйти из аккаунта', exact: true }).click();
  await page.getByRole('heading', { name: 'Выходим из аккаунта…', exact: true }).waitFor();
  if (await page.getByText(user.realName, { exact: true }).count()) throw new Error('Pending logout retains profile');
  releaseLogout();
  await page.getByRole('heading', { name: 'Не удалось подтвердить выход', exact: true }).waitFor();
  if (await page.getByText(user.realName, { exact: true }).count()) throw new Error('Logout failure retains profile');
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await page.getByRole('heading', { name: 'Вы вышли из аккаунта', exact: true }).waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  if (logoutAttempts !== 2 || logins !== loginsBeforeLogout || await page.getByText(title, { exact: true }).count()) throw new Error('Logout silently reauthenticated or retained data');
  await page.goto('http://127.0.0.1:15173/');
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  await page.getByRole('button', { name: 'Профиль', exact: true }).click();
  await page.getByRole('button', { name: 'Выйти из аккаунта', exact: true }).click();
  await page.getByRole('heading', { name: 'Вы вышли из аккаунта', exact: true }).waitFor();
  mode = 'error';
  await page.goto('http://127.0.0.1:15173/?tab=admin');
  await page.getByRole('button', { name: 'Повторить загрузку', exact: true }).waitFor();
  if (await page.getByText(user.realName, { exact: true }).count()) throw new Error('Failed load shows cached profile');
  mode = 'empty';
  await page.getByRole('button', { name: 'Повторить загрузку', exact: true }).click();
  await page.getByText('Пока нет назначенных задач.', { exact: false }).waitFor();
  mode = 'denied';
  await page.goto('http://127.0.0.1:15173/?tab=profile');
  await page.getByRole('heading', { name: 'Доступ изменился', exact: true }).waitFor();
  if (await page.getByText(title, { exact: true }).count() || await page.getByText(user.realName, { exact: true }).count()) throw new Error('Denied shell retains private content');
  if (coreReads || paths.some(path => !['/api/user/get-or-create', '/api/auth/logout', '/api/faculty/me', '/api/faculty/catalog', '/api/faculty/my-tasks', '/api/faculty/access-changes'].includes(path))) throw new Error('Faculty escaped scoped endpoints');
  return { passed: true, coreReads, readonlyProfile: true, retry: true, denied: true, responsive: [320, 1024] };
}
