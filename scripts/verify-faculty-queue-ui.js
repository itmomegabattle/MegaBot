// Browser preview and synthetic API only. No database, credentials or real Telegram.
async page => {
  const state = { users: [{ id: 'admin', realName: 'Администратор', username: '@admin', role: 'admin', active: true, registered: true }],
    faculties: [], facultyCompetencies: [], competencies: [], tasks: [], meetings: [], events: [], messages: {}, availabilities: {}, settings: { availabilityWeekCount: 2 } };
  const row = (id, name, status = 'pending', notificationStatus = 'sent') => ({ id, realName: name, username: `@${id}`, status, version: 5,
    faculty: { id: 'f', name: 'Факультет информационных технологий и программирования' }, role: { id: 'r', label: 'Хэлпер по постановке и хореографии', active: true },
    submittedAt: '2026-10-22T09:00:00.000Z', updatedAt: '2026-10-22T09:00:00.000Z',
    ...(status !== 'pending' ? { decision: { at: '2026-10-22T10:00:00.000Z', reason: '', notificationStatus } } : {}) });
  const entries = [row('fa_a', 'Александрова Александра Александровна'), row('fa_b', 'Петров Пётр'), row('fa_c', 'Уведомление Ожидает', 'approved', 'retry')];
  const posts = [];
  let queueReads = 0;
  let failList = true;
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '', contentType: 'application/javascript' }));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/state') return route.fulfill({ json: state });
    if (url.pathname === '/api/mf/registrations') {
      queueReads++;
      if (failList) { failList = false; return route.fulfill({ status: 503, json: { error: 'Не удалось загрузить заявки. Попробуй ещё раз.' } }); }
      const matches = entries.filter(item => item.status === url.searchParams.get('status'));
      const rows = url.searchParams.has('cursor') ? matches.slice(1) : matches.slice(0, 1);
      return route.fulfill({ json: { initialized: true, total: matches.length, applications: rows, nextCursor: matches.length > 1 && !url.searchParams.has('cursor') ? 'next' : null } });
    }
    const match = url.pathname.match(/^\/api\/mf\/registrations\/(fa_[ab])\/decision$/);
    if (match) {
      const body = route.request().postDataJSON();
      posts.push({ id: match[1], body, key: route.request().headers()['idempotency-key'] });
      const item = entries.find(item => item.id === match[1]);
      const attempts = posts.filter(post => post.id === item.id).length;
      if (item.id === 'fa_a' && attempts === 1) {
        item.status = 'approved'; item.decision = { notificationStatus: 'sent', reason: '', at: item.updatedAt };
        return route.fulfill({ status: 503, json: { error: 'Ответ не подтверждён. Повтори решение.' } });
      }
      if (item.id === 'fa_b' && attempts === 1) { item.version = 6; return route.fulfill({ status: 409, json: { error: 'Версия изменилась' } }); }
      item.status = body.decision === 'approve' ? 'approved' : 'rejected';
      item.decision = { notificationStatus: 'retry', reason: body.reason || '', at: item.updatedAt };
      return route.fulfill({ json: { success: true, status: item.status, notificationQueued: true } });
    }
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('http://127.0.0.1:15173/?tab=profile');
  await page.getByRole('button', { name: 'Админская панель', exact: true }).click();
  await page.getByRole('tab', { name: 'Факультеты', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Заявки от факультетов', exact: true });
  await panel.getByRole('alert').waitFor();
  await panel.getByRole('button', { name: 'Обновить заявки', exact: true }).click();
  await panel.getByRole('heading', { name: entries[0].realName, exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Показать ещё заявки', exact: true }).click();
  await panel.getByRole('heading', { name: 'Петров Пётр', exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Одобрить', exact: true }).first().click();
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle('dark-theme', dark), dark);
      const bounds = await panel.evaluate(async element => {
        await document.fonts.ready;
        return { viewport: innerWidth, content: element.scrollWidth, available: element.clientWidth };
      });
      if (bounds.viewport !== width || bounds.content > bounds.available + 1) throw new Error(`Queue horizontal overflow at ${width}px: ${JSON.stringify(bounds)}`);
      await panel.screenshot({ path: `output/playwright/queue-${width}-${dark ? 'dark' : 'light'}.png`, animations: 'disabled' });
    }
  }
  await panel.getByRole('button', { name: 'Подтвердить одобрение', exact: true }).click();
  const retry = panel.getByRole('button', { name: 'Повторить решение', exact: true });
  await retry.waitFor();
  if (posts.length !== 1 || !await panel.getByRole('button', { name: 'Применить фильтры', exact: true }).isDisabled()) throw new Error('Unknown decision must freeze other actions');
  await retry.click();
  await panel.getByText('Решение сохранено.', { exact: false }).waitFor();
  if (posts.length !== 2 || posts[0].key !== posts[1].key || JSON.stringify(posts[0].body) !== JSON.stringify(posts[1].body)) throw new Error('Retry changed the idempotency intent');
  await panel.getByRole('button', { name: 'Отказать с причиной', exact: true }).click();
  await panel.getByRole('button', { name: 'Отправить отказ', exact: true }).click();
  await panel.getByRole('alert').filter({ hasText: 'Укажи причину' }).waitFor();
  if (posts.length !== 2) throw new Error('Empty rejection reached API');
  await panel.getByRole('textbox', { name: 'Причина отказа — увидит участник' }).fill('Уточни факультет');
  await panel.getByRole('button', { name: 'Отправить отказ', exact: true }).click();
  await panel.getByRole('alert').filter({ hasText: 'Заявка изменилась' }).waitFor();
  await panel.getByRole('button', { name: 'Обновить заявки', exact: true }).click();
  await panel.getByRole('button', { name: 'Отказать с причиной', exact: true }).click();
  await panel.getByRole('textbox', { name: 'Причина отказа — увидит участник' }).fill('  Уточни факультет  ');
  await panel.getByRole('button', { name: 'Отправить отказ', exact: true }).click();
  await panel.getByText('Заявок в этом списке пока нет.', { exact: false }).waitFor();
  if (posts.at(-1).body.expectedVersion !== 6 || posts.at(-1).body.reason !== 'Уточни факультет') throw new Error('Refreshed rejection used stale data');
  await panel.getByRole('combobox', { name: 'Состояние заявки' }).selectOption('approved');
  await panel.getByRole('button', { name: 'Применить фильтры', exact: true }).click();
  await panel.getByText('Уведомление ожидает повторной отправки', { exact: true }).waitFor();
  const persisted = await page.evaluate(() => [...Object.values(localStorage), ...Object.values(sessionStorage)]);
  if (JSON.stringify(persisted).includes(entries[0].realName) || JSON.stringify(persisted).includes('Уточни факультет')) throw new Error('Queue PII was persisted in browser storage');
  state.users[0].role = 'organizer';
  const before = queueReads;
  await page.goto('http://127.0.0.1:15173/?tab=faculties');
  await page.locator('.mega-shell').waitFor();
  if (await page.getByRole('heading', { name: 'Заявки от факультетов', exact: true }).count() || queueReads !== before) throw new Error('Organizer mounted the admin queue');
  return { passed: true, posts: posts.length, sameKeyRetry: true, staleConflict: true, organizerDenied: true, widths: [320, 1024], themes: 2 };
}
