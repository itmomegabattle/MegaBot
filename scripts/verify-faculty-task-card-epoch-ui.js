async page => {
  await page.route('**/task-card-epoch', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div><script src="/task-card-epoch.js"></script>' }));
  await page.route('**/task-card-epoch.js', route => route.fulfill({ contentType: 'application/javascript', path: 'output/playwright/task-card-epoch.js' }));
  // Ignore abort to prove ownership, rather than relying on transport cancellation.
  await page.addInitScript(() => {
    const original = window.fetch; window.fetch = (url, init) => original(url, { ...init, signal: undefined });
    const handlers = new Set(); window.backVisible = false; window.backHandlers = handlers;
    window.Telegram = { WebApp: { BackButton: { show() { window.backVisible = true; }, hide() { window.backVisible = false; }, onClick(fn) { handlers.add(fn); }, offClick(fn) { handlers.delete(fn); } } } };
    window.pressBack = () => [...handlers].forEach(fn => fn());
  });
  let phase = 'review', version = 3, submission = 1, hold = false, failWorkflow = false;
  const pending = [], posts = [], receipts = new Map();
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()); const body = route.request().method() === 'POST' ? route.request().postDataJSON() : null;
    if (url.pathname === '/api/mf/tasks') return route.fulfill({ json: { tasks: [{ id: 'review_task', title: 'Проверка результата', deadline: '2026-11-02', phase, faculty: { id: 'f', label: 'Факультет' }, assignees: ['p', 'q'].map(id => ({ id, name: 'Participant ' + id, available: true })), author: { id: 'A', label: 'Admin A' }, canReview: true, legacy: false, lastChangedAt: null }], total: 1, summary: { active: 1, review: phase === 'review' ? 1 : 0, overdue: 0 }, options: { faculties: [], roles: [], assignees: [], authors: [] }, nextAfter: null, serverDay: new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Moscow' }) } });
    if (url.pathname.endsWith('/workflow') || url.pathname === '/api/mf/tasks/review_task') { if (failWorkflow) { failWorkflow = false; return route.fulfill({ status: 503, json: { error: 'Сбой загрузки' } }); }
      const workflow = { mode: 'review', taskVersion: version, phase, shared: true, allowedActions: ['comment', ...(phase === 'review' ? ['accept', 'return'] : [])], submission: { version: submission, text: 'Общий результат', submittedByLabel: 'Участник', submittedAt: '2026-10-26T00:00:00.000Z' }, history: [], nextAfter: null };
      return route.fulfill({ json: url.pathname.endsWith('/workflow') ? workflow : { task: { id: 'review_task', title: 'Проверка результата', description: 'Синтетическая задача', deadline: '2026-11-02' }, workflow } }); }
    if (url.pathname.endsWith('/discussion')) return route.fulfill({ json: { taskVersion: version, messages: [{ id: 'thread', actorLabel: 'Участник', text: 'PRIVATE ' + url.searchParams.get('participantId'), at: '2026-10-26T00:00:00.000Z' }], nextAfter: null } });
    if (body && /^\/api\/mf\/tasks\/review_task\/(?:review|comment)$/.test(url.pathname)) {
      const key = route.request().headers()['idempotency-key']; posts.push({ body, key, path: url.pathname });
      if (receipts.has(key)) return route.fulfill({ json: receipts.get(key) });
      if (hold) return new Promise(resolve => pending.push(async (status, json) => { if (status === 200) receipts.set(key, json); await route.fulfill({ status, json }); resolve(); }));
      version++; phase = body.action === 'return' ? 'in_progress' : 'completed';
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: { requests: [], applications: [], roles: [], initialized: true } });
  });
  await page.goto('http://127.0.0.1:15173/task-card-epoch');
  const open = () => page.getByRole('button', { name: 'Результат и обсуждение', exact: true });
  const openCard = async step => { try { await open().click(); } catch { throw new Error('Reviewer entry missing at ' + step + ': ' + (await page.locator('body').innerText()).slice(0, 2400)); } };
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await openCard('initial');
  await page.getByText('PRIVATE p', { exact: true }).waitFor();
  if (!await page.evaluate(() => window.backVisible && window.backHandlers.size === 1)) throw new Error('Core card BackButton has competing owner');
  await page.getByRole('combobox', { name: 'Исполнитель', exact: true }).selectOption('q');
  await page.getByText('PRIVATE q', { exact: true }).waitFor();
  if (await page.getByText('PRIVATE p', { exact: true }).count()) throw new Error('Previous private thread retained');
  await page.getByRole('textbox', { name: 'Что нужно доработать', exact: true }).fill('Добавить подтверждение');
  await page.getByRole('button', { name: 'Вернуть на доработку', exact: true }).click();
  await page.getByText('Задача возвращена на доработку.', { exact: true }).waitFor();
  if (posts[0].body.expectedVersion !== 3 || posts[0].body.expectedSubmissionVersion !== 1 || posts[0].body.reason !== 'Добавить подтверждение') throw new Error('Reviewer CAS/reason missing');
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent === 'Закрыть' && !button.disabled));
  await page.evaluate(() => window.pressBack());
  phase = 'review'; version = 5; submission = 2; hold = true;
  await openCard('after-return');
  await page.getByRole('button', { name: 'Принять результат', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[aria-busy="true"]'));
  if (pending.length !== 1) throw new Error('Accept not held');
  await page.evaluate(() => window.pressBack());
  if (!await page.getByRole('dialog').count()) throw new Error('Back dismissed an uncertain pending mutation');
  await page.evaluate(() => window.switchTaskSession('B'));
  await openCard('actor-B');
  await page.getByRole('textbox', { name: 'Комментарий', exact: true }).fill('PRIVATE CURRENT B');
  phase = 'completed'; version = 6;
  await pending[0](200, { success: true }); await settle();
  if (await page.getByText('Результат принят.', { exact: true }).count() || await page.getByRole('textbox', { name: 'Комментарий', exact: true }).inputValue() !== 'PRIVATE CURRENT B') throw new Error('Stale success affected new actor');
  await page.getByRole('button', { name: 'Отправить комментарий', exact: true }).click();
  if (pending.length !== 2) throw new Error('Comment not held');
  await page.evaluate(() => window.switchTaskSession('A'));
  failWorkflow = true;
  await openCard('actor-A-ABA');
  await page.getByText('Сбой загрузки', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Повторить сохранение', exact: true }).waitFor();
  await pending[1](401, { error: 'PRIVATE OLD B DENIED' }); await settle();
  if (!await page.getByRole('dialog').count() || await page.getByText('PRIVATE OLD B DENIED', { exact: true }).count()) throw new Error('Old denial closed new card');
  const refreshBefore = await page.getByLabel('Refreshes').textContent();
  await page.getByRole('button', { name: 'Повторить сохранение', exact: true }).click();
  await page.getByText('Результат принят.', { exact: true }).waitFor();
  if (JSON.stringify(posts.at(-1)) !== JSON.stringify(posts[1])) throw new Error('Remounted uncertain intent lost original key/body/path');
  if (await page.getByLabel('Refreshes').textContent() !== refreshBefore) throw new Error('Stale callback refreshed another session');
  return { passed: true, checks: 'actual MiniApp reviewer entry, return CAS, private thread switch, keyed actor ABA, held old200/401, preserved current draft and same-key intent recovery' };
}
