// Real App/shell and Telegram navigation, synthetic scoped API only.
async page => {
  await page.addInitScript(() => {
    const handlers = new Set();
    window.backState = { visible: false, handlers, last: null };
    window.Telegram = { WebApp: { initData: 'synthetic-list', ready() {}, expand() {}, close() {}, BackButton: {
      show() { window.backState.visible = true; }, hide() { window.backState.visible = false; },
      onClick(fn) { handlers.add(fn); window.backState.last = fn; }, offClick(fn) { handlers.delete(fn); },
    } } };
    window.pressBack = () => [...handlers].forEach(fn => fn());
    const fetchOriginal = window.fetch; window.fetch = (url, init) => fetchOriginal(url, { ...init, signal: undefined });
  });
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '', contentType: 'application/javascript' }));
  const user = { id: 'list_actor', role: 'faculty_helper', registered: true, active: true, realName: 'Мария Иванова', username: '@list', facultyId: 'f', competencies: ['Свет'], primaryCompetency: 'Свет' };
  const task = { id: 'base', title: 'Задача', description: '', deadline: '2030-11-02', status: 'assigned', workflowPhase: 'new', deadlineGroup: 'Позже' };
  const tasks = [
    { ...task, id: 'old', title: 'Просроченная задача', deadline: '2020-10-01', deadlineGroup: 'Просрочено' },
    { ...task, id: 'today', title: 'Задача на сегодня', deadline: new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' }).format(new Date()), deadlineGroup: 'Сегодня' },
    ...Array.from({ length: 50 }, (_, i) => ({ ...task, id: 'task_' + i, title: 'Длинная задача ' + i + ' — подготовить оборудование факультетского выступления' })),
    { ...task, id: 'no_due', title: 'Без срока', deadline: '', deadlineGroup: 'Без срока' },
    ...['review_a', 'review_b'].map(id => ({ ...task, id, title: 'Проверка ' + id, status: 'in_progress', workflowPhase: 'review', deadline: '2020-10-01', deadlineGroup: 'На проверке' })),
    { ...task, id: 'done', title: 'Принятая задача', status: 'completed', workflowPhase: 'completed', deadlineGroup: 'Завершённые' },
    { ...task, id: 'cancel', title: 'Отменённая задача', status: 'cancelled', deadlineGroup: 'Завершённые' },
  ];
  let holdReview = false, releaseReview, expireCursor = false;
  const requests = [];
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()); const path = url.pathname;
    if (path === '/api/user/get-or-create' || path === '/api/auth/me') return route.fulfill({ json: { scope: 'faculty', externalOnly: true, user } });
    if (path === '/api/faculty/me') return route.fulfill({ json: { user } });
    if (path === '/api/faculty/catalog') return route.fulfill({ json: { faculties: [{ id: 'f', name: 'Факультет' }], roles: [] } });
    if (path === '/api/faculty/access-changes') return route.fulfill({ json: { initialized: true, requests: [], total: 0 } });
    if (path === '/api/faculty/my-tasks') {
      requests.push(Object.fromEntries(url.searchParams));
      if (url.searchParams.get('after') && expireCursor) { expireCursor = false; return route.fulfill({ status: 400, json: { error: 'Страница устарела' } }); }
      const scoped = tasks.filter(task => task.title.toLowerCase().includes((url.searchParams.get('q') || '').toLowerCase()));
      const closed = task => ['completed', 'cancelled'].includes(task.status);
      const actionable = task => !closed(task) && task.workflowPhase !== 'review';
      const filter = url.searchParams.get('status');
      const filtered = scoped.filter(task => closed(task) === (url.searchParams.get('view') === 'completed') && (!filter || filter === 'all'
        || (filter === 'action' ? actionable(task) : filter === 'overdue' ? task.id === 'old' : (task.status === 'cancelled' ? 'cancelled' : task.workflowPhase) === filter)));
      const start = Number(url.searchParams.get('after') || 0);
      const data = { tasks: filtered.slice(start, start + 20), total: filtered.length,
        summary: { action: scoped.filter(actionable).length, review: scoped.filter(task => !closed(task) && task.workflowPhase === 'review').length, overdue: scoped.filter(task => task.id === 'old').length },
        nextAfter: start + 20 < filtered.length ? String(start + 20) : null };
      if (filter === 'review' && holdReview) { holdReview = false; return new Promise(resolve => { releaseReview = () => route.fulfill({ json: data }).then(resolve); }); }
      return route.fulfill({ json: data });
    }
    if (path.endsWith('/workflow')) return route.fulfill({ json: { mode: 'legacy', taskVersion: 1 } });
    if (path.endsWith('/discussion')) return route.fulfill({ json: { messages: [], nextAfter: null } });
    if (path === '/api/state') throw new Error('List requested core state');
    throw new Error('Unexpected list API ' + path);
  });
  await page.goto('http://127.0.0.1:15173/');
  const openButtons = () => page.getByRole('button', { name: 'Открыть задачу', exact: true });
  const count = number => page.waitForFunction(number => [...document.querySelectorAll('button')].filter(button => button.textContent === 'Открыть задачу').length === number, number).catch(() => { throw new Error('List count mismatch: expected ' + number + ', query=' + JSON.stringify(requests.at(-1))); });
  await page.getByRole('button', { name: 'Требуют действия: 53', exact: true }).waitFor();
  for (const width of [320, 1024]) for (const dark of [false, true]) {
    await page.setViewportSize({ width, height: 900 }); await page.evaluate(dark => document.documentElement.classList.toggle('dark-theme', dark), dark);
    try {
      await page.waitForFunction(width => innerWidth === width && document.documentElement.scrollWidth <= width + 1, width, { timeout: 3_000 });
    } catch (error) {
      const dimensions = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }));
      throw new Error(`List overflow at ${width}px: ${JSON.stringify(dimensions)}`, { cause: error });
    }
    await page.screenshot({ path: `output/playwright/faculty-list-${width}-${dark ? 'dark' : 'light'}.png`, animations: 'disabled' });
  }
  await page.evaluate(() => document.documentElement.classList.remove('dark-theme'));
  await page.getByRole('button', { name: 'На проверке: 2', exact: true }).click(); await count(2);
  if (requests.at(-1).status !== 'review' || requests.at(-1).view !== 'active') throw new Error('Review summary did not filter server query');
  await page.getByRole('button', { name: 'Просрочено: 1', exact: true }).click(); await count(1);
  await page.getByRole('heading', { name: 'Просроченная задача', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Завершённые', exact: true }).click(); await count(2);
  await page.getByRole('heading', { name: 'Отменённая задача', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Активные', exact: true }).click(); await count(20);
  await page.getByRole('searchbox', { name: 'Найти задачу', exact: true }).fill('Длинная');
  await page.getByRole('button', { name: 'Требуют действия: 50', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Следующие', exact: true }).click();
  await page.getByRole('heading', { name: tasks.find(task => task.id === 'task_20').title, exact: true }).waitFor();
  const searchInput = page.getByRole('searchbox', { name: 'Найти задачу', exact: true });
  await searchInput.focus();
  tasks.find(task => task.id === 'task_20').title += ' · обновлено другим аккаунтом';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('heading', { name: tasks.find(task => task.id === 'task_20').title, exact: true }).waitFor();
  if (!await searchInput.evaluate(element => element === document.activeElement) || requests.at(-1).after !== '20' || requests.at(-1).q !== 'Длинная') throw new Error('Quiet own-list refresh lost focus/filter/page');
  const trigger = openButtons().nth(14); await trigger.scrollIntoViewIfNeeded();
  const position = await page.evaluate(() => window.scrollY);
  const id = await trigger.getAttribute('data-faculty-task-id');
  await trigger.click(); await page.getByRole('dialog').waitFor();
  if (!await page.evaluate(() => window.backState.visible && window.backState.handlers.size === 1)) throw new Error('Card does not own Telegram BackButton');
  await page.evaluate(() => { window.savedOldBack = window.backState.last; window.pressBack(); });
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(({ position, id }) => Math.abs(window.scrollY - position) < 2 && document.activeElement?.dataset.facultyTaskId === id, { position, id }).catch(async () => { throw new Error('Return position/focus mismatch ' + JSON.stringify({ expected: { position, id }, actual: await page.evaluate(() => ({ top: scrollY, focused: document.activeElement?.outerHTML })) })); });
  if (await page.getByRole('searchbox', { name: 'Найти задачу', exact: true }).inputValue() !== 'Длинная' || requests.at(-1).after !== '20') throw new Error('Back lost filters/cursor');
  expireCursor = true; await openButtons().first().click(); await page.getByRole('dialog').waitFor();
  await page.evaluate(() => window.pressBack());
  await page.getByRole('heading', { name: tasks.find(task => task.id === 'task_0').title, exact: true }).waitFor();
  if (requests.at(-1).after || requests.at(-1).q !== 'Длинная') throw new Error('Expired server cursor did not reset safely while retaining the filter');
  await page.getByRole('button', { name: 'Профиль', exact: true }).click();
  await page.getByRole('heading', { name: 'Мой профиль', exact: true }).waitFor();
  await page.evaluate(() => window.savedOldBack());
  await page.getByRole('heading', { name: 'Мой профиль', exact: true }).waitFor();
  await page.evaluate(() => window.pressBack());
  await page.getByRole('heading', { name: 'Мои задачи', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Следующие', exact: true }).click();
  await page.getByRole('heading', { name: tasks.find(task => task.id === 'task_20').title, exact: true }).waitFor();
  await page.evaluate(() => {
    const Original = Date; const advanced = Original.now() + 86_400_000;
    window.Date = class extends Original { constructor(...args) { super(...(args.length ? args : [advanced])); } static now() { return advanced; } };
    window.dispatchEvent(new Event('focus'));
  });
  await page.getByRole('heading', { name: tasks.find(task => task.id === 'task_0').title, exact: true }).waitFor();
  if (requests.at(-1).after) throw new Error('Day-change refresh retained an obsolete cursor');
  await page.getByRole('searchbox', { name: 'Найти задачу', exact: true }).fill('');
  await page.getByRole('button', { name: 'Требуют действия: 53', exact: true }).waitFor();
  holdReview = true; await page.getByRole('button', { name: 'На проверке: 2', exact: true }).click();
  await page.getByText('Загружаем данные…', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Завершённые', exact: true }).click(); await count(2);
  await releaseReview();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.getByRole('heading', { name: 'Отменённая задача', exact: true }).waitFor();
  if (await page.getByRole('heading', { name: 'Проверка review_a', exact: true }).count()) throw new Error('Late reader replaced current filtered list');
  return { passed: true, checks: 'real App, scoped summary/filter queries, active/completed, 55-task paging/search, Telegram nested BackButton, preserved cursor/scroll/focus and stale reader isolation; both themes/320/1024' };
}
