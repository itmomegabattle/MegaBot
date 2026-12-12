async page => {
  const css = (await page.request.get('http://127.0.0.1:15173').then(response => response.text())).match(/href="([^"]+\.css)"/)[1];
  await page.route('**/mf-control', route => route.fulfill({ contentType: 'text/html', body: '<link rel="stylesheet" href="' + css + '"><div id="root"></div><script src="/task-card-epoch.js"></script>' }));
  await page.route('**/task-card-epoch.js', route => route.fulfill({ contentType: 'application/javascript', path: 'output/playwright/task-card-epoch.js' }));
  await page.addInitScript(() => { const fetch = window.fetch; window.fetch = (url, init) => fetch(url, { ...init, signal: undefined }); const handlers = new Set(); window.backHandlers = handlers; window.Telegram = { WebApp: { BackButton: { show() {}, hide() {}, onClick(fn) { handlers.add(fn); }, offClick(fn) { handlers.delete(fn); } } } }; window.pressBack = () => [...handlers].forEach(fn => fn()); });
  const queries = [], held = [], mutations = []; let expired = false, holdMutation = false, nextDay = false, denyList = false, restricted = false;
  const versions = new Map(), phases = new Map();
  const tasks = Array.from({ length: 55 }, (_, i) => ({ id: 'q' + i, title: 'Задача ' + i + (i === 0 ? ' · Очень длинное название проверки факультетской постановки' : ''), deadline: '2030-12-31', faculty: { id: i % 2 ? 'g' : 'f', label: i % 2 ? 'Другой факультет' : 'Факультет' }, assignees: [{ id: 'p', name: 'Участник', available: true }], author: { id: 'A', label: 'Автор' }, canReview: true, legacy: false, phase: 'review', lastChangedAt: '2026-10-28T12:00:00.000Z' }));
  const options = { faculties: [{ id: 'f', label: 'Факультет' }, { id: 'g', label: 'Другой факультет' }], roles: [{ id: 'sound', label: 'Звукарь' }], assignees: [{ id: 'p', label: 'Участник' }], authors: [{ id: 'A', label: 'Автор' }] };
  const day = () => new Date(Date.now() + (nextDay ? 86400000 : 0)).toLocaleDateString('en-CA', { timeZone: 'Europe/Moscow' });
  const list = query => { const start = Number(query.get('after') || 0); let selected = tasks.filter(task => (!query.get('facultyId') || task.faculty.id === query.get('facultyId')) && (!query.get('status') || (phases.get(task.id) || task.phase) === query.get('status')));
    if (query.get('view') === 'completed') selected = [];
    return { tasks: selected.slice(start, start + 20).map(task => ({ ...task, phase: phases.get(task.id) || task.phase })), total: selected.length, summary: { active: 55, review: 55 - phases.size, overdue: 0 }, options, nextAfter: selected.length > start + 20 ? String(start + 20) : null, serverDay: day() }; };
  await page.route('**/api/**', route => {
    const request = route.request(), url = new URL(request.url()), body = request.method() === 'POST' ? request.postDataJSON() : null;
    if (url.pathname === '/api/mf/tasks') {
      if (denyList) return route.fulfill({ status: 401, json: { error: 'Доступ закрыт' } });
      queries.push(url.search); if (url.searchParams.get('q') === 'hold') return new Promise(resolve => held.push(async (status, data) => { await route.fulfill({ status, json: data }); resolve(); }));
      if (expired && url.searchParams.get('after')) { expired = false; return route.fulfill({ status: 400, json: { error: 'Страница устарела' } }); }
      return route.fulfill({ json: list(url.searchParams) });
    }
    const match = url.pathname.match(/^\/api\/mf\/tasks\/(q\d+)$/);
    if (match) { const task = tasks.find(task => task.id === match[1]); const phase = phases.get(task.id) || 'review'; return route.fulfill({ json: { task: { ...task, description: 'Общее описание' }, workflow: { mode: 'review', taskVersion: versions.get(task.id) || 3, phase, status: 'in_progress', resultRestricted: restricted, allowedActions: restricted ? [] : ['comment', ...(phase === 'review' ? ['accept', 'return'] : [])], history: [], nextAfter: null, submission: restricted ? null : { version: 1, text: 'PRIVATE REVIEW RESULT', submittedAt: '2026-10-28T12:00:00.000Z', submittedByLabel: 'Участник' } } } }); }
    if (url.pathname.endsWith('/discussion')) return route.fulfill({ json: { taskVersion: 3, messages: [], nextAfter: null } });
    if (body && url.pathname.endsWith('/review')) {
      mutations.push({ path: url.pathname, body, key: request.headers()['idempotency-key'] });
      if (holdMutation) return new Promise(resolve => held.push(async (status, json) => { const id = url.pathname.split('/')[4]; if (status === 200) { phases.set(id, body.action === 'accept' ? 'completed' : 'in_progress'); versions.set(id, 4); } await route.fulfill({ status, json }); resolve(); }));
      const id = url.pathname.split('/')[4]; phases.set(id, body.action === 'accept' ? 'completed' : 'in_progress'); versions.set(id, body.expectedVersion + 1); return route.fulfill({ json: { success: true } });
    }
    if (url.pathname === '/api/faculty/catalog') return route.fulfill({ json: { faculties: [], roles: [] } });
    return route.fulfill({ json: { roles: [], requests: [], applications: [], initialized: true } });
  });
  await page.goto('http://127.0.0.1:15173/mf-control');
  const control = page.getByRole('region', { name: 'Контроль задач факультетов' });
  await control.getByText('Найдено: 55', { exact: true }).waitFor();
  await control.getByRole('button', { name: 'Создать задачу', exact: true }).click();
  if (await page.evaluate(() => document.activeElement?.getAttribute('aria-label')) !== 'Название') throw new Error('Create action did not focus batch form');
  await control.getByRole('button', { name: 'Следующая страница' }).click(); await control.getByText('Задача 20', { exact: true }).waitFor();
  await control.getByRole('searchbox').focus(); tasks[20].title += ' · обновлено другим аккаунтом';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await control.getByText(tasks[20].title, { exact: true }).waitFor();
  if (!await control.getByRole('searchbox').evaluate(element => element === document.activeElement) || !queries.at(-1).includes('after=20')) throw new Error('Quiet core-list refresh lost focus/page');
  const row = control.locator('li').filter({ hasText: 'Задача 20' }); const open = row.getByRole('button', { name: 'Результат и обсуждение' });
  await open.scrollIntoViewIfNeeded(); const scroll = await page.evaluate(() => scrollY); await open.click();
  await page.getByRole('dialog').getByText('PRIVATE REVIEW RESULT').waitFor();
  phases.set('q20', 'in_progress'); versions.set('q20', 4);
  await page.getByRole('dialog').getByText('В работе', { exact: true }).waitFor({ timeout: 15000 });
  phases.set('q20', 'review'); versions.set('q20', 5);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('button', { name: 'Принять результат', exact: true }).waitFor();
  if (await page.evaluate(() => window.backHandlers.size) !== 1) throw new Error('MF nested BackButton has competing owner');
  await page.getByRole('textbox', { name: 'Что нужно доработать', exact: true }).fill('Добавить подтверждение');
  await page.getByRole('button', { name: 'Вернуть на доработку', exact: true }).click(); await page.getByText('Задача возвращена на доработку.', { exact: true }).waitFor();
  if (mutations[0].body.expectedVersion !== 5 || mutations[0].body.expectedSubmissionVersion !== 1) throw new Error('Shared card lost fresh review CAS');
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent === 'Закрыть' && !button.disabled)); await page.evaluate(() => window.pressBack());
  await control.getByText(tasks[20].title, { exact: true }).waitFor(); await page.waitForFunction(() => document.activeElement?.textContent === 'Результат и обсуждение');
  if (Math.abs(await page.evaluate(() => scrollY) - scroll) > 100 || !queries.at(-1).includes('after=20')) throw new Error('Back lost page/position/focus');
  await control.locator('summary').click(); await control.getByRole('combobox', { name: 'Факультет', exact: true }).selectOption('f');
  await control.getByText('Найдено: 28', { exact: true }).waitFor();
  await control.getByRole('combobox', { name: 'Текущая роль доступного исполнителя', exact: true }).selectOption('sound');
  await control.getByRole('combobox', { name: 'Порядок', exact: true }).selectOption('updated');
  await control.getByRole('combobox', { name: 'Группировка', exact: true }).selectOption('faculty');
  await control.getByRole('button', { name: 'Следующая страница' }).click(); await control.getByText('Задача 40', { exact: true }).waitFor();
  expired = true; await control.getByRole('button', { name: 'Обновить список' }).click(); await control.getByText(/Задача 0 ·/, { exact: false }).waitFor();
  if (!queries.at(-1).includes('facultyId=f') || queries.at(-1).includes('after=')) throw new Error('Expired cursor did not retain filters on first-page reset');
  await control.getByRole('searchbox').fill('hold'); await page.waitForTimeout(350); if (!held.length) throw new Error('Old list request was not held');
  await control.getByRole('searchbox').fill('current'); await page.waitForTimeout(350); await control.getByText('Найдено: 28', { exact: true }).waitFor();
  await held.shift()(200, { ...list(new URLSearchParams()), tasks: [{ ...tasks[0], title: 'PRIVATE OLD LIST' }] });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (await page.getByText('PRIVATE OLD LIST').count()) throw new Error('Held old list overwrote current query');
  await control.getByRole('searchbox').fill('hold'); await page.waitForTimeout(350);
  await page.evaluate(() => window.switchTaskSession('B')); await control.getByText('Найдено: 55', { exact: true }).waitFor();
  await held.shift()(401, { error: 'PRIVATE OLD DENIAL' }); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (await page.getByText('PRIVATE OLD DENIAL').count() || !await control.getByRole('searchbox').isVisible()) throw new Error('Old denied read affected new actor');
  await control.getByRole('button', { name: 'На проверке: 54' }).click(); await control.getByText('Найдено:', { exact: false }).first().waitFor();
  for (const theme of ['light', 'dark']) for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 900 }); await page.evaluate(theme => document.documentElement.classList.toggle('dark-theme', theme === 'dark'), theme);
    await page.waitForFunction(width => innerWidth === width && document.documentElement.scrollWidth <= width, width, { timeout: 3_000 })
      .catch(error => { throw new Error(`Control horizontal overflow at ${width}px`, { cause: error }); });
    await control.getByRole('searchbox').scrollIntoViewIfNeeded(); await page.screenshot({ path: 'output/playwright/mf07-control-' + theme + '-' + width + '.png' });
  }
  await control.getByRole('searchbox').fill('hold'); await page.waitForTimeout(350);
  await page.evaluate(() => window.switchTaskSession('A')); await control.getByRole('searchbox').fill('CURRENT A'); await control.getByText('Найдено: 28', { exact: true }).waitFor();
  for (const reply of held.splice(0)) await reply(200, { ...list(new URLSearchParams()), tasks: [{ ...tasks[0], title: 'PRIVATE ABA OLD LIST' }] });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (await page.getByText('PRIVATE ABA OLD LIST').count()) throw new Error('ABA list owner was not isolated');
  await control.getByRole('button', { name: 'Следующая страница' }).click(); await control.getByText('Задача 40', { exact: true }).waitFor();
  await control.locator('li').filter({ hasText: 'Задача 40' }).getByRole('button', { name: 'Результат и обсуждение' }).click();
  await page.getByRole('dialog').getByText('PRIVATE REVIEW RESULT').waitFor(); holdMutation = true;
  await page.getByRole('button', { name: 'Принять результат', exact: true }).click();
  await page.waitForFunction(() => !!document.querySelector('[role="dialog"] [aria-busy="true"]'));
  const queryCount = queries.length; nextDay = true;
  await page.evaluate(() => { const DateClass = Date; window.Date = class extends DateClass { constructor(...args) { super(...(args.length ? args : [DateClass.now() + 86400000])); } static now() { return DateClass.now() + 86400000; } }; dispatchEvent(new Event('focus')); window.pressBack(); });
  if (queries.length !== queryCount || !await page.getByRole('dialog').count()) throw new Error('Midnight/focus interrupted uncertain card');
  await held.shift()(200, { success: true }); await page.getByText('Результат принят.', { exact: true }).waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent === 'Закрыть' && !button.disabled)); await page.evaluate(() => window.pressBack());
  await control.getByText(/Задача 0 ·/).waitFor();
  if (queries.at(-1).includes('after=') || !queries.at(-1).includes('facultyId=f')) throw new Error('Close across midnight did not reset cursor and retain filter');
  await control.getByRole('button', { name: 'Результат и обсуждение' }).first().click();
  await page.getByRole('dialog').getByText('PRIVATE REVIEW RESULT').waitFor();
  await page.waitForTimeout(100); restricted = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('dialog').getByText('Текст результата и причины возврата доступны автору задачи и администратору.', { exact: false }).waitFor();
  if (await page.getByText('PRIVATE REVIEW RESULT', { exact: true }).count() || await page.getByRole('button', { name: 'Принять результат', exact: true }).count() || await page.getByRole('textbox', { name: 'Комментарий', exact: true }).count()) throw new Error('Same-version restricted200 retained private result/actions');
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click();
  denyList = true; await control.getByRole('button', { name: 'Обновить список' }).click(); await control.getByRole('alert').waitFor();
  if (await control.locator('li').count() || await control.getByRole('searchbox').count()) throw new Error('Current denial retained private list state');
  return { passed: true, checks: 'actual MiniApp server query55/paging/filter reset, shared return/accept CAS/Back/focus/page, create focus, expired/day cursor, uncertain midnight lock, old200/401+ABA, current deny cleanup and themes320/1024' };
}
