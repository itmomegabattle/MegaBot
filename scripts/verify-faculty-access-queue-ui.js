async page => {
  const state = { users: [{ id: 'admin', realName: 'Администратор', username: '@admin', role: 'admin', active: true, registered: true }], faculties: [{ id: 'old_f', name: 'Первый факультет' }], facultyCompetencies: [], competencies: [], tasks: [], meetings: [], events: [], messages: {}, availabilities: {}, settings: { availabilityWeekCount: 2 } };
  const roles = [{ id: 'old', label: 'Световик', active: true }, { id: 'target', label: 'Хэлпер по постановке и хореографии', active: true }, { id: 'archive', label: 'Прежняя роль', active: false }, { id: 'extra', label: 'Экранщик', active: true }];
  const make = (id, name, status = 'pending') => ({ id, version: 1, status, faculty: { id: 'new_f', name: 'Факультет информационных технологий и программирования' }, role: roles[1], user: { id: `u_${id}`, realName: name, username: `@${id}`, facultyId: 'old_f', competencies: ['Световик', 'Прежняя роль'], primaryCompetency: 'Световик', active: true }, currentRoleIds: ['old', 'archive'] });
  const entries = [make('change_a', 'Александрова Александра Александровна'), make('change_b', 'Петров Пётр'), ...Array.from({ length: 21 }, (_, index) => make(`cancel_${index}`, `Отменённый ${index}`, 'cancelled'))];
  const posts = [];
  let reads = 0, denied = false;
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '', contentType: 'application/javascript' }));
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/state') return route.fulfill({ json: state });
    if (url.pathname === '/api/mf/roles') return route.fulfill({ json: { initialized: true, roles } });
    if (url.pathname === '/api/mf/registrations') return route.fulfill({ json: { initialized: true, total: 0, applications: [], nextCursor: null } });
    if (url.pathname === '/api/mf/access-changes') {
      reads++;
      if (denied) return route.fulfill({ status: 403, json: {} });
      const matches = entries.filter(item => item.status === url.searchParams.get('status')), offset = Number(url.searchParams.get('offset'));
      return route.fulfill({ json: { initialized: true, total: matches.length, requests: matches.slice(offset, offset + 20), nextOffset: offset + 20 < matches.length ? offset + 20 : null } });
    }
    const match = url.pathname.match(/^\/api\/mf\/access-changes\/(change_a|change_b|change_b2)\/decision$/);
    if (match) {
      const body = route.request().postDataJSON();
      posts.push({ id: match[1], key: route.request().headers()['idempotency-key'], body });
      const entry = entries.find(item => item.id === match[1]), attempts = posts.filter(item => item.id === entry.id).length;
      if (entry.id === 'change_b' && attempts === 1) {
        entry.status = 'cancelled'; entry.version = 2;
        entries.push(make('change_b2', 'Петров Пётр'));
        return route.fulfill({ status: 409, json: {} });
      }
      entry.status = body.decision === 'approve' ? 'approved' : 'rejected'; entry.version = 2;
      entry.decision = { reason: body.reason || '', notificationStatus: 'retry' };
      return route.fulfill({ status: entry.id === 'change_a' && attempts === 1 ? 503 : 200, json: { success: true, status: entry.status, notificationQueued: true } });
    }
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('http://127.0.0.1:15173/?tab=profile');
  await page.getByRole('button', { name: 'Админская панель', exact: true }).click();
  await page.getByRole('tab', { name: 'Факультеты', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Запросы изменения доступа', exact: true });
  await panel.getByRole('heading', { name: entries[0].user.realName, exact: true }).waitFor();
  const cardA = panel.locator('li').filter({ has: page.getByRole('heading', { name: entries[0].user.realName, exact: true }) });
  await cardA.getByRole('button', { name: 'Одобрить изменение', exact: true }).click();
  if (!await cardA.getByRole('checkbox', { name: roles[1].label, exact: true }).isDisabled()) throw new Error('Requested primary role is editable');
  await cardA.getByRole('checkbox', { name: 'Экранщик', exact: true }).check();
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 1600 });
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle('dark-theme', dark), dark);
      const bounds = await panel.evaluate(async element => {
        await document.fonts.ready;
        return { viewport: innerWidth, content: element.scrollWidth, available: element.clientWidth };
      });
      if (bounds.viewport !== width || bounds.content > bounds.available + 1) throw new Error(`Admin access queue overflow at ${width}px: ${JSON.stringify(bounds)}`);
      await cardA.screenshot({ path: `output/playwright/access-queue-${width}-${dark}.png`, animations: 'disabled' });
    }
    if (width === 320) {
      await cardA.getByRole('button', { name: 'Отмена решения', exact: true }).click();
      if (posts.length || await cardA.getByRole('checkbox').count()) throw new Error('Cancelling a mobile draft sent a decision or retained roles');
      await cardA.getByRole('button', { name: 'Одобрить изменение', exact: true }).click();
      await cardA.getByRole('checkbox', { name: 'Экранщик', exact: true }).check();
    }
  }
  await cardA.getByRole('button', { name: 'Подтвердить изменение доступа', exact: true }).click();
  await panel.getByRole('button', { name: 'Повторить решение доступа', exact: true }).waitFor();
  if (!await panel.getByRole('combobox', { name: 'Состояние запроса', exact: true }).isDisabled()) throw new Error('Uncertain decision allows changing query');
  await panel.getByRole('button', { name: 'Повторить решение доступа', exact: true }).click();
  await panel.getByRole('heading', { name: 'Петров Пётр', exact: true }).waitFor();
  if (JSON.stringify(posts[0]) !== JSON.stringify(posts[1]) || posts[0].body.roleIds.join(',') !== 'old,archive,target,extra') throw new Error('Decision retry changed key/body or lost explicit roles');
  const cardB = panel.locator('li').filter({ has: page.getByRole('heading', { name: 'Петров Пётр', exact: true }) });
  await cardB.getByRole('button', { name: 'Отказать в изменении', exact: true }).click();
  await cardB.getByRole('button', { name: 'Отправить отказ в изменении', exact: true }).click();
  if (posts.length !== 2) throw new Error('Empty rejection was sent');
  await cardB.getByRole('textbox', { name: 'Причина отказа — увидит участник', exact: true }).fill('  Уточни факультет  ');
  await cardB.getByRole('button', { name: 'Отправить отказ в изменении', exact: true }).click();
  await panel.getByText('Запрос или доступ изменились.', { exact: false }).waitFor();
  if (await panel.getByRole('heading', { name: 'Петров Пётр', exact: true }).count()) throw new Error('Conflict leaves stale decision available');
  await panel.getByRole('button', { name: 'Обновить запросы доступа', exact: true }).click();
  await cardB.getByRole('button', { name: 'Отказать в изменении', exact: true }).click();
  await cardB.getByRole('textbox', { name: 'Причина отказа — увидит участник', exact: true }).fill('Уточни факультет');
  await cardB.getByRole('button', { name: 'Отправить отказ в изменении', exact: true }).click();
  await panel.getByText('В этом списке пока нет запросов.', { exact: true }).waitFor();
  if (posts.at(-1).id !== 'change_b2' || posts.at(-1).body.expectedVersion !== 1 || 'roleIds' in posts.at(-1).body) throw new Error('Rejection uses stale request or changes roles');
  await panel.getByRole('combobox', { name: 'Состояние запроса', exact: true }).selectOption('approved');
  await panel.getByText('Уведомление ожидает повтора', { exact: true }).waitFor();
  await panel.getByRole('combobox', { name: 'Состояние запроса', exact: true }).selectOption('cancelled');
  await panel.getByRole('button', { name: 'Следующие запросы', exact: true }).click();
  await panel.getByRole('heading', { name: 'Отменённый 20', exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Предыдущие запросы', exact: true }).click();
  await panel.getByRole('heading', { name: 'Отменённый 0', exact: true }).waitFor();
  denied = true;
  await panel.getByRole('button', { name: 'Обновить запросы доступа', exact: true }).click();
  await panel.getByText('Доступ к запросам закрыт.', { exact: false }).waitFor();
  if (await panel.getByRole('heading', { name: 'Отменённый 0', exact: true }).count()) throw new Error('Denied queue retains PII');
  if (await page.evaluate(() => JSON.stringify([...Object.values(localStorage), ...Object.values(sessionStorage)]).includes('Уточни факультет'))) throw new Error('Decision reason persisted in browser storage');
  state.users[0].role = 'organizer';
  const before = reads;
  await page.goto('http://127.0.0.1:15173/?tab=faculties');
  await page.locator('.mega-shell').waitFor();
  if (await page.getByRole('region', { name: 'Запросы изменения доступа', exact: true }).count() || reads !== before) throw new Error('Organizer mounted admin access queue');
  return { passed: true, explicitRoles: true, sameKeyRetry: true, staleConflict: true, pagination: true, denied: true, organizerDenied: true };
}
