async page => {
  await page.addInitScript(() => { window.Telegram = { WebApp: { initData: 'synthetic-faculty', ready() {}, expand() {}, close() {} } }; });
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '', contentType: 'application/javascript' }));
  const user = { id: 'card_actor', role: 'faculty_helper', registered: true, active: true, realName: 'Мария Иванова', username: '@card', facultyId: 'f', competencies: ['Свет'], primaryCompetency: 'Свет' };
  const task = { id: 'card_task', title: 'Подготовить световую партитуру факультетского выступления', description: 'Проверить свет и согласовать акценты с постановщиком.', deadline: '2026-11-02', status: 'assigned' };
  let phase = 'new', version = 1, failedOnce = false, denied = false, cancelled = false;
  const receipts = new Map(), submissions = [], messages = [], calls = [];
  const history = [];
  let holdRefresh = false, releaseRefresh;
  await page.route('**/api/**', async route => {
    const request = route.request(); const url = new URL(request.url()); const path = url.pathname;
    if (path === '/api/user/get-or-create') return route.fulfill({ json: { scope: 'faculty', externalOnly: true, user } });
    if (path === '/api/auth/me') return route.fulfill({ json: { scope: 'faculty', user } });
    if (path === '/api/faculty/me') return route.fulfill({ json: { user } });
    if (path === '/api/faculty/catalog') return route.fulfill({ json: { faculties: [{ id: 'f', name: 'Факультет' }], roles: [] } });
    if (path === '/api/faculty/my-tasks') {
      const all = [task, ...Array.from({ length: 22 }, (_, i) => ({ ...task, id: 'other_' + i, title: 'Другая задача ' + i }))].filter(item => item.title.toLowerCase().includes((url.searchParams.get('q') || '').toLowerCase()));
      const start = Number(url.searchParams.get('after') || 0);
      return route.fulfill({ json: { tasks: all.slice(start, start + 20).map(item => ({ ...item, workflowPhase: phase })), total: all.length, nextAfter: start + 20 < all.length ? String(start + 20) : null } });
    }
    if (path.endsWith('/workflow')) {
      const data = { taskId: task.id, taskVersion: version, mode: 'review', status: cancelled ? 'cancelled' : 'in_progress', allowedActions: ['comment', ...(cancelled ? [] : phase === 'new' ? ['start'] : phase === 'in_progress' ? ['submit'] : [])], shared: true, phase, submission: submissions.at(-1) || null, history, nextAfter: null };
      if (holdRefresh) { holdRefresh = false; return new Promise(resolve => { releaseRefresh = () => route.fulfill({ json: { ...data, taskVersion: version + 1, phase: 'completed', allowedActions: ['comment'] } }).then(resolve); }); }
      return route.fulfill({ status: denied ? 403 : 200, json: data });
    }
    if (path === '/api/faculty/tasks/' + task.id) return route.fulfill({ json: { task } });
    if (path.endsWith('/discussion')) return route.fulfill({ json: { taskVersion: version, messages, nextAfter: null } });
    if (path.endsWith('/action') || path.endsWith('/comment')) {
      const body = request.postDataJSON(); const key = request.headers()['idempotency-key']; calls.push({ body, key });
      if (receipts.has(key)) return route.fulfill({ json: receipts.get(key) });
      if (body.expectedVersion !== version) return route.fulfill({ status: 409, json: { error: 'Обнови задачу' } });
      version++;
      if (path.endsWith('/comment')) messages.push({ id: 'comment_' + version, text: body.text, actorLabel: 'Вы', at: '2026-10-26T00:00:00.000Z' });
      else {
        phase = body.action === 'start' ? 'in_progress' : 'review';
        history.push({ version, action: body.action, actorLabel: 'Вы', at: '2026-10-26T00:00:00.000Z' });
        if (body.action === 'submit') submissions.push({ version: 1, text: body.text, link: body.link, submittedByLabel: 'Вы', submittedAt: '2026-10-26T00:00:00.000Z' });
      }
      const result = { success: true, taskId: task.id, version, phase, notificationQueued: true }; receipts.set(key, result);
      if (body.action === 'submit' && !failedOnce) { failedOnce = true; return route.abort('connectionfailed'); }
      return route.fulfill({ json: result });
    }
    if (path.startsWith('/api/state')) throw new Error('Faculty card requested core state');
    throw new Error('Unexpected card API ' + path);
  });
  await page.goto('http://127.0.0.1:15173/');
  await page.getByRole('button', { name: 'Следующие', exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('button')].filter(button => button.textContent === 'Открыть задачу').length === 3);
  if (await page.getByRole('button', { name: 'Открыть задачу', exact: true }).count() !== 3) throw new Error('Task list did not page');
  await page.getByRole('button', { name: 'Предыдущие', exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('button')].filter(button => button.textContent === 'Открыть задачу').length === 20);
  await page.getByRole('button', { name: 'Открыть задачу', exact: true }).first().click();
  await page.getByRole('button', { name: 'Начать работу', exact: true }).click();
  await page.getByRole('textbox', { name: 'Что сделано', exact: true }).waitFor();
  await page.waitForTimeout(100); holdRefresh = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  for (let attempt = 0; !releaseRefresh && attempt < 100; attempt++) await page.waitForTimeout(25);
  if (!releaseRefresh) throw new Error('Visible idle card did not request background refresh');
  await page.getByRole('textbox', { name: 'Что сделано', exact: true }).fill('Свет проверен, <img src=x onerror=alert(1)> остаётся обычным текстом.');
  await releaseRefresh(); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (!(await page.getByRole('textbox', { name: 'Что сделано', exact: true }).inputValue()).includes('Свет проверен')) throw new Error('Held background reply replaced an active draft');
  await page.getByRole('textbox', { name: 'Ссылка на результат (необязательно)', exact: true }).fill('https://example.com/evidence');
  await page.getByRole('textbox', { name: 'Комментарий', exact: true }).fill('Вопрос до сдачи');
  await page.getByRole('button', { name: 'Отправить комментарий', exact: true }).click();
  await page.getByText('Комментарий сохранён.', { exact: true }).waitFor();
  if (!(await page.getByRole('textbox', { name: 'Что сделано', exact: true }).inputValue()).includes('Свет проверен')) throw new Error('Comment erased result draft');
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await page.getByRole('button', { name: 'Открыть задачу', exact: true }).first().click();
  if (await page.getByRole('textbox', { name: 'Ссылка на результат (необязательно)', exact: true }).inputValue() !== 'https://example.com/evidence') throw new Error('Comment erased persistent result/link draft');
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle('dark-theme', dark), dark);
      const contrast = await page.getByRole('status').filter({ hasText: 'Задача общая' }).evaluate(element => {
        const style = getComputedStyle(element);
        const luminance = color => color.match(/[\d.]+/g).slice(0, 3).map(Number).map(channel => { const value = channel / 255; return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4; }).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
        const values = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
        return (values[0] + .05) / (values[1] + .05);
      });
      if (contrast < 4.5) throw new Error('Shared result notice contrast below 4.5:1');
      await page.waitForFunction(width => innerWidth === width && document.documentElement.scrollWidth <= width + 1, width, { timeout: 3_000 })
        .catch(error => { throw new Error(`Card overflow at ${width}px`, { cause: error }); });
      await page.screenshot({ path: `output/playwright/faculty-task-card-${width}-${dark ? 'dark' : 'light'}.png`, animations: 'disabled' });
    }
  }
  await page.evaluate(() => document.documentElement.classList.remove('dark-theme'));
  for (let index = 0; index < 7; index++) { await page.keyboard.press('Tab'); if (!await page.evaluate(() => document.querySelector('[role="dialog"]').contains(document.activeElement))) throw new Error('Card focus escaped the dialog'); }
  await page.getByRole('button', { name: 'Отправить на проверку', exact: true }).click();
  await page.getByRole('button', { name: 'Повторить сохранение', exact: true }).waitFor();
  if (!await page.getByRole('textbox', { name: 'Что сделано', exact: true }).isDisabled()) throw new Error('Uncertain command fields remained editable');
  await page.getByRole('button', { name: 'Повторить сохранение', exact: true }).click();
  await page.getByText('Результат отправлен на проверку.', { exact: true }).waitFor();
  if (calls.filter(call => call.body.action === 'submit').length !== 2 || calls.at(-1).key !== calls.at(-2).key) throw new Error('Retry did not reuse intent');
  if (await page.locator('img[src="x"]').count()) throw new Error('Result text became HTML');
  await page.getByRole('textbox', { name: 'Комментарий', exact: true }).fill('Вопрос организатору');
  await page.getByRole('button', { name: 'Отправить комментарий', exact: true }).click();
  await page.getByText('Вопрос организатору', { exact: true }).waitFor();
  // The other account accepts while this card remains open: no navigation/focus event.
  phase = 'completed'; version++;
  await page.getByRole('dialog').getByText('Принята', { exact: true }).waitFor({ timeout: 15000 });
  if (await page.getByRole('textbox', { name: 'Что сделано', exact: true }).count()) throw new Error('Remote acceptance retained stale submit form');
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click();
  phase = 'in_progress';
  await page.getByRole('button', { name: 'Открыть задачу', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Что сделано', exact: true }).fill('Черновик при отмене');
  cancelled = true; version++;
  await page.getByRole('button', { name: 'Отправить на проверку', exact: true }).click();
  await page.getByRole('button', { name: 'Обновить карточку', exact: true }).click();
  await page.getByRole('dialog').getByText('Отменена', { exact: true }).waitFor();
  if (await page.getByRole('button', { name: 'Отправить на проверку', exact: true }).count()) throw new Error('Cancelled card retained submit action');
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Найти задачу', exact: true }).fill('несуществующая');
  await page.getByText('По этим условиям задач нет.', { exact: false }).waitFor();
  await page.getByRole('searchbox', { name: 'Найти задачу', exact: true }).fill('');
  denied = true;
  await page.getByRole('button', { name: 'Открыть задачу', exact: true }).first().click();
  await page.getByRole('heading', { name: 'Доступ изменился', exact: true }).waitFor();
  if (await page.getByRole('dialog').count()) throw new Error('Denied card retained private result');
  denied = false;
  await page.goto('http://127.0.0.1:15173/?task=' + task.id);
  await page.getByRole('dialog').waitFor();
  await page.getByRole('dialog').getByText('Отменена', { exact: true }).waitFor();
  return { passed: true, checks: 'real App task paging, start/submit/comment, remote acceptance refresh without navigation, uncertain same-key retry, plain text/safe link, responsive card, deny cleanup; synthetic API' };
}
