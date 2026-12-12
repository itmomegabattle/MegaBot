async page => {
  // Actual MiniApp component and parent session ownership, synthetic HTTP only.
  const html = '<link rel="stylesheet" href="' + (await page.request.get('http://127.0.0.1:15173').then(r => r.text())).match(/href="([^"]+\.css)"/)[1] + '"><div id="root"></div><script src="/task-card-epoch.js"></script>';
  await page.route('**/task-batch', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.route('**/task-card-epoch.js', route => route.fulfill({ contentType: 'application/javascript', path: 'output/playwright/task-card-epoch.js' }));
  await page.addInitScript(() => { const fetch = window.fetch; window.fetch = (url, init) => fetch(url, { ...init, signal: undefined }); });
  const posts = [], held = [], receipts = new Map(); let hold = false, empty = true, stale = false, deny = false, malformedStatus = false, single = false;
  const result = { success: true, persisted: true, batchId: 'batch-created', rows: [{ facultyId: 'f', taskId: 'created-task', recipients: 2, phase: 'new', notification: { sent: 0, queued: 1, unbound: 1, retry: 0, failed: 0 } }] };
  await page.route('**/api/**', route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path === '/api/mf/tasks') return route.fulfill({ json: { tasks: [], total: 0, summary: { active: 0, review: 0, overdue: 0 }, options: { faculties: [], roles: [], assignees: [], authors: [] }, nextAfter: null, serverDay: new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Moscow' }) } });
    if (path === '/api/faculty/catalog') return route.fulfill({ json: { faculties: [{ id: 'f', name: 'Факультет' }, { id: 'g', name: 'Без исполнителей' }], roles: [{ id: 'role1', label: 'Дизайн' }, { id: 'role2', label: 'Ответственные' }] } });
    if (path.endsWith('/preview')) {
      posts.push({ path, body: request.postDataJSON() });
      const subset = request.postDataJSON().selector.userIds;
      const members = [{ id: 'p', label: 'Участник А', telegramBound: true }, ...(!single ? [{ id: 'q', label: 'Участник Б', telegramBound: false }] : [])].filter(user => !subset || subset.includes(user.id));
      return route.fulfill({ json: { fingerprint: (request.postDataJSON().task.title === 'Предпросмотр получателей' ? 'b' : 'a').repeat(64), totalRecipients: members.length, emptyFacultyIds: empty ? ['g'] : [], rows: [{ facultyId: 'f', facultyName: 'Факультет', members }, ...(empty ? [{ facultyId: 'g', facultyName: 'Без исполнителей', members: [] }] : [])] } });
    }
    if (path === '/api/mf/task-batches') {
      if (request.postDataJSON().expectedFingerprint !== 'a'.repeat(64)) throw new Error('Provisional audience fingerprint used to create Tasks');
      const key = request.headers()['idempotency-key'], body = request.postData(); posts.push({ key, body, path });
      if (deny) return route.fulfill({ status: 401, json: { error: 'Доступ отозван' } });
      if (receipts.has(key)) return route.fulfill({ json: receipts.get(key) });
      if (stale) { stale = false; return route.fulfill({ status: 409, json: { error: 'Аудитория изменилась. Проверь новый предпросмотр.' } }); }
      if (hold) return new Promise(resolve => held.push(async (status, data) => { if (status === 200 && data.persisted === true) receipts.set(key, data); await route.fulfill({ status, json: data }); resolve(); }));
      receipts.set(key, result); return route.fulfill({ json: result });
    }
    if (path.startsWith('/api/mf/task-batches/')) return route.fulfill({ json: malformedStatus ? {} : { ...result, rows: [{ ...result.rows[0], notification: { ...result.rows[0].notification, queued: 0, sent: 1 } }] } });
    return route.fulfill({ json: { requests: [], applications: [], roles: [], initialized: true } });
  });
  await page.goto('http://127.0.0.1:15173/task-batch');
  const form = page.getByRole('region', { name: 'Новое поручение факультетам' });
  const fill = async title => { await form.getByRole('textbox', { name: 'Название', exact: true }).fill(title); await form.locator('input[type="date"]').fill('2030-12-31'); };
  const preview = () => form.getByRole('button', { name: 'Проверить исполнителей', exact: true });
  const create = () => form.getByRole('button', { name: 'Назначить задачи', exact: true });
  await fill('Проверка пяти факультетов');
  await form.getByRole('combobox', { name: 'Исполнители', exact: true }).selectOption('roles');
  await form.getByRole('checkbox', { name: 'Дизайн', exact: true }).check(); await form.getByRole('checkbox', { name: 'Ответственные', exact: true }).check();
  const recipientA = form.getByRole('checkbox', { name: 'Участник А', exact: true });
  const recipientB = form.getByRole('checkbox', { name: 'Участник Б · Telegram не подключён', exact: true });
  await recipientB.uncheck();
  if (!await recipientB.isVisible() || await recipientB.isChecked()) throw new Error('Excluded person disappeared or remained selected');
  await preview().click(); await form.getByText('Будут назначены: 1').waitFor();
  if (posts.at(-1).body.selector.userIds.join(',') !== 'p') throw new Error('Excluded recipient leaked into final server preview');
  await recipientB.check(); await recipientA.uncheck(); await recipientB.uncheck();
  if (!await preview().isDisabled()) throw new Error('Empty recipient selection could be submitted');
  await recipientA.check(); await recipientB.check();
  await preview().click(); await form.getByText('Будут назначены: 2').waitFor();
  for (const theme of ['light', 'dark']) for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 900 }); await page.evaluate(theme => document.documentElement.classList.toggle('dark-theme', theme === 'dark'), theme);
    await page.waitForFunction(width => innerWidth === width && document.documentElement.scrollWidth <= width, width, { timeout: 3_000 })
      .catch(error => { throw new Error(`Batch form horizontal overflow at ${width}px`, { cause: error }); });
    if (await form.locator('input[type="date"]').evaluate(input => parseFloat(getComputedStyle(input).fontSize) < 16)) throw new Error('Mobile input would zoom');
    await form.screenshot({ path: 'output/playwright/mf06-batch-form-' + theme + '-' + width + '.png' });
  }
  if (!await create().isDisabled()) throw new Error('Partial empty batch must require explicit confirmation');
  await form.getByRole('checkbox', { name: 'Создать задачи только для факультетов с исполнителями' }).check();
  stale = true; await create().click(); await form.getByRole('alert').filter({ hasText: 'Аудитория изменилась' }).waitFor();
  await preview().click(); await form.getByRole('checkbox', { name: 'Создать задачи только для факультетов с исполнителями' }).check();
  hold = true; await create().click(); await page.waitForFunction(() => !!document.querySelector('[aria-busy="true"]'));
  const unconfirmedIntent = posts.at(-1); await held[0](200, {});
  const retry = () => form.getByRole('button', { name: 'Подтвердить тот же запрос' });
  await retry().waitFor(); await retry().click();
  if (unconfirmedIntent.key !== posts.at(-1).key || unconfirmedIntent.body !== posts.at(-1).body) throw new Error('Unconfirmed200 lost exact intent');
  await held[1](503, { error: 'Сохранение не подтверждено' }); await retry().waitFor(); const lastIntent = posts.at(-1);
  await page.reload(); await retry().waitFor(); hold = false;
  await retry().click(); await form.getByText('Поручение сохранено', { exact: true }).waitFor();
  if (lastIntent.key !== posts.at(-1).key || lastIntent.body !== posts.at(-1).body) throw new Error('Remount must retry the exact frozen key/body');
  if (!await page.getByLabel('Refreshes').textContent().then(text => text.includes('A:0'))) throw new Error('Current creation did not refresh actual MiniApp');
  await form.getByRole('button', { name: 'Обновить доставку' }).click(); await form.getByText(/отправлено 1/).waitFor();
  malformedStatus = true; await form.getByRole('button', { name: 'Обновить доставку' }).click(); await form.getByRole('alert').waitFor();
  if (!await form.getByText(/отправлено 1/).count()) throw new Error('Malformed status discarded saved result'); malformedStatus = false;
  await form.getByRole('button', { name: 'Новое поручение' }).click(); empty = false;
  await fill('Old A held'); await preview().click(); hold = true; await create().click();
  await page.waitForFunction(() => !!document.querySelector('[aria-busy="true"]')); const old = held.at(-1);
  await page.evaluate(() => window.switchTaskSession('B')); await fill('PRIVATE B CURRENT');
  await old(200, result); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (await form.getByRole('textbox', { name: 'Название', exact: true }).inputValue() !== 'PRIVATE B CURRENT' || await form.getByText('Поручение сохранено', { exact: true }).count()) throw new Error('Old success changed current actor');
  await preview().click(); await create().click(); await page.waitForFunction(() => !!document.querySelector('[aria-busy="true"]')); const oldB = held.at(-1);
  await page.evaluate(() => window.switchTaskSession('A')); await retry().waitFor();
  await oldB(401, { error: 'PRIVATE B OLD DENIAL' }); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (await page.getByText('PRIVATE B OLD DENIAL').count()) throw new Error('Old denial affected ABA actor');
  hold = false; await retry().click(); await form.getByText('Поручение сохранено', { exact: true }).waitFor();
  for (const theme of ['light', 'dark']) for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 900 }); await page.evaluate(theme => document.documentElement.classList.toggle('dark-theme', theme === 'dark'), theme);
    await page.waitForFunction(width => innerWidth === width && document.documentElement.scrollWidth <= width, width, { timeout: 3_000 })
      .catch(error => { throw new Error(`Batch UI horizontal overflow at ${width}px`, { cause: error }); });
    await form.screenshot({ path: 'output/playwright/mf06-batch-' + theme + '-' + width + '.png' });
  }
  await form.getByRole('button', { name: 'Новое поручение' }).click(); single = true;
  await page.reload();
  await recipientA.waitFor();
  if (await recipientB.count()) throw new Error('Fresh singleton audience retained removed member');
  await recipientA.uncheck(); if (!await recipientA.isVisible()) throw new Error('Singleton cannot be deselected and restored');
  await recipientA.check(); single = false;
  await page.evaluate(() => {
    Object.defineProperty(window, 'sessionStorage', { configurable: true, get() { throw new DOMException('Blocked', 'SecurityError'); } });
    window.mountBatchOnly();
  });
  await page.getByLabel('Actor').waitFor({ state: 'detached' });
  await recipientB.waitFor();
  await fill('PRIVATE STORAGE BLOCKED'); await preview().click(); await form.getByText('Будут назначены: 2').waitFor();
  deny = true; await create().click(); await form.getByRole('alert').filter({ hasText: 'Доступ изменился' }).waitFor();
  if (await form.getByText('Будут назначены: 2').count() || await form.getByRole('textbox').count() || await form.getByText(/Участник А/).count()) throw new Error('Blocked storage prevented denied-access privacy cleanup');
  return { passed: true, checks: 'actual MiniApp preview/roles/partial empty/stale409, malformed200 +503 durable exact retry/remount, sent vs saved, old200/401 ABA, throwing storage getter mount/deny cleanup and actual dark/light320/1024' };
}
