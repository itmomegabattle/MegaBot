async page => {
  const css = (await page.request.get('http://127.0.0.1:15173').then(response => response.text())).match(/href="([^"]+\.css)"/)[1];
  await page.route('**/mf-calendar', route => route.fulfill({ contentType: 'text/html', body: '<link rel="stylesheet" href="' + css + '"><div id="root"></div><script src="/task-card-epoch.js"></script>' }));
  await page.route('**/task-card-epoch.js', route => route.fulfill({ contentType: 'application/javascript', path: 'output/playwright/task-card-epoch.js' }));
  await page.addInitScript(() => {
    const OriginalDate = Date; window.Date = class extends OriginalDate { constructor(...args) { super(...(args.length ? args : ['2026-10-28T12:00:00Z'])); } static now() { return new OriginalDate('2026-10-28T12:00:00Z').getTime(); } };
    const fetch = window.fetch; window.fetch = (url, init) => fetch(url, { ...init, signal: undefined });
    const handlers = new Set(); window.backHandlers = handlers; window.Telegram = { WebApp: { BackButton: { show() {}, hide() {}, onClick(fn) { handlers.add(fn); }, offClick(fn) { handlers.delete(fn); } } } }; window.pressBack = () => [...handlers].forEach(fn => fn());
  });
  const tasks = Array.from({ length: 58 }, (_, i) => ({ id: 'c' + i, version: 1, title: 'Календарная задача ' + i + (i === 0 ? ' · Длинное название совместной задачи факультета с проверкой всей строки' : ''), deadline: i < 55 ? '2026-10-28' : i === 55 ? '' : i === 56 ? '28.10' : '2026-11-01', faculty: { id: 'f', label: 'Факультет' }, assignees: [{ id: 'p', name: 'Участник', available: true }], author: { id: 'A', label: 'Автор' }, canReview: true, legacy: false, phase: 'in_progress', lastChangedAt: '2026-10-28T12:00:00.000Z' }));
  const options = { faculties: [{ id: 'f', label: 'Факультет' }], roles: [{ id: 'sound', label: 'Звукарь' }], assignees: [{ id: 'p', label: 'Участник' }], authors: [{ id: 'A', label: 'Автор' }] };
  const queries = [], posts = [], held = []; let failures = 2, denyRead = false, holdMutation = false, expired = false;
  const dated = task => /^\d{4}-\d{2}-\d{2}$/.test(task.deadline);
  function selection(query) { return tasks.filter(task => (!query.get('facultyId') || task.faculty.id === query.get('facultyId')) && (!dated(task) ? !query.get('from') && !query.get('to') || query.get('includeUnscheduled') === '1' : (!query.get('from') || task.deadline >= query.get('from')) && (!query.get('to') || task.deadline <= query.get('to')))); }
  function list(query) { const whole = selection(query); const day = query.get('day'); const rows = whole.filter(task => !day || (day === 'unscheduled' ? !dated(task) : task.deadline === day)); const after = Number(query.get('after') || 0); return { tasks: rows.slice(after, after + 20), total: whole.length, summary: { active: whole.length, review: 0, overdue: 0 }, options, nextAfter: rows.length > after + 20 ? String(after + 20) : null, serverDay: '2026-10-28' }; }
  function calendar(query) { const result = list(query), whole = selection(query), month = query.get('month'), day = query.get('day'); return { ...result, calendar: { month, selectedDay: day, dayTotal: whole.filter(task => day === 'unscheduled' ? !dated(task) : task.deadline === day).length, unscheduledTotal: whole.filter(task => !dated(task)).length, outsideTotal: whole.filter(task => dated(task) && !task.deadline.startsWith(month)).length, days: Array.from({ length: new Date(month + '-01T12:00:00Z').getUTCMonth() === 9 ? 31 : 30 }, (_, i) => { const date = month + '-' + String(i + 1).padStart(2, '0'), rows = whole.filter(task => task.deadline === date); return { day: date, total: rows.length, tasks: rows.slice(0, 3) }; }) } }; }
  await page.route('**/api/**', route => {
    const request = route.request(), url = new URL(request.url());
    if (['/api/mf/tasks', '/api/mf/tasks/calendar'].includes(url.pathname)) {
      queries.push(url); const data = url.pathname.endsWith('/calendar') ? calendar(url.searchParams) : list(url.searchParams);
      if (url.searchParams.get('q') === 'hold') return new Promise(resolve => held.push(async (status, json) => { await route.fulfill({ status, json }); resolve(); }));
      if (expired && url.searchParams.get('after')) { expired = false; return route.fulfill({ status: 400, json: { error: 'Страница устарела' } }); }
      return route.fulfill({ json: data });
    }
    const match = url.pathname.match(/^\/api\/mf\/tasks\/(c\d+)$/);
    if (match) { if (denyRead) return route.fulfill({ status: 503, json: { error: 'Временно недоступно' } }); const task = tasks.find(task => task.id === match[1]); return route.fulfill({ json: { task: { ...task, description: 'Описание задачи' }, workflow: { mode: 'review', taskVersion: task.version, phase: 'in_progress', status: 'in_progress', allowedActions: ['comment', 'deadline'], history: [], nextAfter: null } } }); }
    if (url.pathname.endsWith('/discussion')) return route.fulfill({ json: { taskVersion: 1, messages: [], nextAfter: null } });
    if (url.pathname.endsWith('/deadline')) {
      const body = request.postDataJSON(), key = request.headers()['idempotency-key']; posts.push({ path: url.pathname, body, key });
      if (holdMutation) return new Promise(resolve => held.push(async (status, json) => { await route.fulfill({ status, json }); resolve(); }));
      if (failures-- > 0) return route.fulfill(failures === 1 ? { status: 503, json: { error: 'Запись не подтверждена' } } : { json: { success: true } });
      const task = tasks.find(task => task.id === url.pathname.split('/')[4]); task.deadline = body.deadline; task.version++;
      return route.fulfill({ json: { success: true, taskId: task.id, version: task.version, notificationQueued: true } });
    }
    return route.fulfill({ json: { faculties: [], roles: [], requests: [], applications: [], initialized: true } });
  });
  await page.setViewportSize({ width: 1024, height: 900 }); await page.goto('http://127.0.0.1:15173/mf-calendar');
  const control = page.getByRole('region', { name: 'Контроль задач факультетов' }); await control.getByText('Найдено: 58', { exact: true }).waitFor();
  await control.locator('summary').click(); await control.getByRole('combobox', { name: 'Факультет', exact: true }).selectOption('f');
  await control.getByRole('combobox', { name: 'Текущая роль доступного исполнителя', exact: true }).selectOption('sound');
  await control.locator('input[aria-label="Срок с · МСК"]').fill('2026-10-01'); await control.locator('input[aria-label="Срок по · МСК"]').fill('2026-10-31');
  await control.getByLabel('Включать «Без срока» при выбранном периоде').check(); await control.getByText('Найдено: 57', { exact: true }).waitFor();
  await control.getByRole('button', { name: 'Календарь', exact: true }).click();
  const grid = control.getByRole('list', { name: 'Дни месяца' }); await grid.getByText('Ещё 52', { exact: true }).waitFor();
  if (await grid.locator('li button').count() !== 31 || queries.at(-1).searchParams.get('from') !== '2026-10-01' || queries.at(-1).searchParams.get('roleId') !== 'sound') throw new Error('Calendar lost shared filters or bounded month');
  const today = grid.getByRole('button', { name: /28 октября 2026.*Задач: 55/ }); if (await today.getAttribute('aria-current') !== 'date' || await today.getAttribute('aria-pressed') !== 'true') throw new Error('Today and selected-day states missing');
  await grid.getByRole('button', { name: /29 октября 2026.*Задач: 0/ }).click(); await control.getByRole('heading', { name: /29 октября 2026/ }).waitFor();
  if (await grid.getByRole('button', { name: /28 октября 2026/ }).getAttribute('aria-pressed') !== 'false' || await grid.getByRole('button', { name: /29 октября 2026/ }).getAttribute('aria-pressed') !== 'true') throw new Error('Selected day does not differ from today');
  await control.getByRole('button', { name: 'Сегодня', exact: true }).click(); await grid.getByText('Ещё 52', { exact: true }).waitFor();
  await control.getByRole('button', { name: 'Следующая страница' }).click(); await control.getByRole('heading', { name: 'Календарная задача 20', exact: true }).waitFor();
  const row = control.locator('li').filter({ has: page.getByRole('heading', { name: 'Календарная задача 20', exact: true }) });
  const open = row.getByRole('button', { name: 'Результат и обсуждение', exact: true }); await open.scrollIntoViewIfNeeded(); await open.click();
  const dialog = page.getByRole('dialog'); await dialog.getByText('Описание задачи', { exact: true }).waitFor();
  if (await page.evaluate(() => window.backHandlers.size) !== 1) throw new Error('Calendar card lost exclusive native Back');
  await dialog.locator('summary').click(); await dialog.locator('input[aria-label="Новый срок · до конца дня МСК"]').fill('2026-11-05');
  if (!await dialog.getByRole('button', { name: 'Сохранить новый срок' }).isDisabled()) throw new Error('Deadline has no explicit confirmation');
  await dialog.getByRole('checkbox').check(); await dialog.getByRole('button', { name: 'Сохранить новый срок' }).click(); await dialog.getByText('Запись не подтверждена').waitFor();
  await page.evaluate(() => window.pressBack()); if (!await dialog.count()) throw new Error('Uncertain deadline allowed Back');
  denyRead = true; await page.evaluate(() => window.switchTaskSession('B')); await control.getByText('Найдено: 58', { exact: true }).waitFor();
  await page.evaluate(() => window.switchTaskSession('A')); await grid.getByText('Ещё 52', { exact: true }).waitFor(); await control.getByRole('heading', { name: 'Календарная задача 20', exact: true }).waitFor();
  const reopened = control.locator('li').filter({ has: page.getByRole('heading', { name: 'Календарная задача 20', exact: true }) }).getByRole('button', { name: 'Результат и обсуждение' });
  await reopened.scrollIntoViewIfNeeded(); const scroll = await page.evaluate(() => scrollY); await reopened.click();
  await dialog.getByText('Временно недоступно', { exact: true }).waitFor(); await dialog.getByRole('button', { name: 'Повторить сохранение' }).click(); await dialog.getByText('Срок не подтверждён. Повтори запрос с тем же ключом.', { exact: true }).waitFor();
  if (JSON.stringify(posts[0]) !== JSON.stringify(posts[1])) throw new Error('Malformed 2xx/remount changed deadline intent');
  denyRead = false; await dialog.getByRole('button', { name: 'Повторить сохранение' }).click(); await dialog.getByText('Новый срок сохранён.', { exact: false }).waitFor();
  if (JSON.stringify(posts[0]) !== JSON.stringify(posts[2]) || posts[0].body.expectedVersion !== 1) throw new Error('Deadline retry lost frozen CAS/key/body');
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent === 'Закрыть' && !button.disabled)); await page.evaluate(() => window.pressBack());
  await control.getByText('Найдено: 56', { exact: true }).waitFor(); await page.waitForFunction(() => document.activeElement?.textContent === 'Задачи факультетов');
  if (Math.abs(await page.evaluate(() => scrollY) - scroll) > 120 || queries.at(-1).searchParams.get('after') !== '20') throw new Error('Calendar card return lost scroll/day page: ' + JSON.stringify({ scroll, actual: await page.evaluate(() => scrollY), query: queries.at(-1).search }));
  await control.getByRole('button', { name: 'Список', exact: true }).click(); await control.getByText('Найдено: 56', { exact: true }).waitFor(); if (queries.at(-1).searchParams.get('to') !== '2026-10-31') throw new Error('List/calendar period changed');
  await control.getByRole('button', { name: 'Календарь', exact: true }).click(); await grid.getByText('Ещё 51', { exact: true }).waitFor();
  await control.getByRole('button', { name: 'Следующий месяц' }).click(); await control.getByRole('heading', { name: 'ноябрь 2026 г.', exact: true }).waitFor();
  await control.getByRole('button', { name: 'Сегодня', exact: true }).click(); await grid.getByText('Ещё 51', { exact: true }).waitFor();
  await control.getByRole('button', { name: 'Без срока: 2', exact: true }).click(); await control.getByRole('heading', { name: 'Календарная задача 56', exact: true }).waitFor();
  for (const theme of ['light', 'dark']) for (const width of [320, 375, 390, 430, 768, 1024]) {
    await page.setViewportSize({ width, height: 900 }); await page.evaluate(theme => document.documentElement.classList.toggle('dark-theme', theme === 'dark'), theme);
    if (width === 320) { await control.locator('input[aria-label="День месяца · МСК"]').fill('2026-10-28'); await control.getByRole('heading', { name: /28 октября 2026/ }).waitFor(); }
    await page.waitForFunction(width => innerWidth === width && document.documentElement.scrollWidth <= width, width, { timeout: 3_000 })
      .catch(error => { throw new Error(`Calendar horizontal overflow at ${width}px`, { cause: error }); });
    await control.getByRole('region', { name: 'Календарь сроков' }).scrollIntoViewIfNeeded(); await page.screenshot({ path: 'output/playwright/mf08-calendar-' + theme + '-' + width + '.png' });
  }
  await control.getByRole('searchbox').fill('hold'); await page.waitForTimeout(350); await control.getByRole('searchbox').fill('current'); await page.waitForTimeout(350);
  const poisoned = calendar(new URLSearchParams('month=2026-10&day=2026-10-28')); poisoned.tasks = [{ ...tasks[0], title: 'PRIVATE OLD CALENDAR' }]; await held.shift()(200, poisoned);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); if (await page.getByText('PRIVATE OLD CALENDAR').count()) throw new Error('Old calendar overwrote current filter');
  await control.getByRole('searchbox').fill('hold'); await page.waitForTimeout(350); await page.evaluate(() => window.switchTaskSession('B')); await control.getByText('Найдено: 58', { exact: true }).waitFor(); await held.shift()(401, { error: 'PRIVATE OLD DENIAL' });
  await page.evaluate(() => window.switchTaskSession('A')); await control.getByRole('searchbox').fill('current A'); await page.waitForTimeout(350); for (const release of held.splice(0)) await release(200, poisoned);
  if (await page.getByText(/PRIVATE OLD/).count()) throw new Error('Calendar actor ABA accepted old response');
  expired = true; const beforeExpiry = queries.length; await control.getByRole('button', { name: 'Следующая страница' }).click();
  for (let attempt = 0; attempt < 60 && (queries.length < beforeExpiry + 2 || queries.at(-1).searchParams.get('after')); attempt++) await page.waitForTimeout(25);
  await control.getByRole('heading', { name: tasks[0].title, exact: true }).waitFor();
  if (expired || queries.at(-1).searchParams.get('after') || queries.at(-1).searchParams.get('facultyId') !== 'f') throw new Error('Calendar expired cursor did not keep scoped filters: ' + JSON.stringify({ expired, last: queries.slice(-4).map(url => url.search) }));
  return { passed: true, checks: 'actual MiniApp shared list/calendar filters/counts/month/day55/overflow/undated/MSK, explicit deadline confirmation, failed commit + remount + GET503 + malformed2xx exact retry/CAS, exclusive Back/day/page/scroll/focus, late200/401/ABA/expired cursor and light/dark320/375/390/430/768/1024; native mobile keyboard remains external acceptance' };
}
