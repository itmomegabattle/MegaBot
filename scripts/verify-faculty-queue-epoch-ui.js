async page => {
  await page.route('**/queue-epoch', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div><script src="/queue-epoch.js"></script>' }));
  await page.route('**/queue-epoch.js', route => route.fulfill({ contentType: 'application/javascript', path: 'output/playwright/queue-epoch.js' }));
  // Emulate an uncancellable transport: stale responses must still be ignored by generation.
  await page.addInitScript(() => { const original = window.fetch; window.fetch = (url, init) => original(url, { ...init, signal: undefined }); });
  let actor = 'A';
  let postCount = 0;
  let readCount = 0;
  let denied = false;
  let oldPost, newPost, oldRefresh;
  const row = name => ({ id: 'fa_test', realName: name, username: '@test', version: 5, status: 'pending', faculty: { id: 'f', name: 'Факультет' }, role: { id: 'r', label: 'Световик', active: true } });
  const fulfillList = (route, name) => route.fulfill({ json: { initialized: true, total: 1, applications: [row(name)], nextCursor: null } });
  await page.route('**/api/mf/registrations**', async route => {
    if (route.request().method() === 'POST') {
      postCount++;
      if (postCount === 1) return new Promise(resolve => { oldPost = () => route.fulfill({ status: 409, json: { error: 'Old response' } }).then(resolve); });
      return new Promise(resolve => { newPost = () => route.fulfill({ json: { success: true, status: 'approved' } }).then(resolve); });
    }
    readCount++;
    if (denied) return route.fulfill({ status: 403, json: { error: 'Denied' } });
    if (readCount === 4) return new Promise(resolve => { oldRefresh = () => fulfillList(route, 'Old refresh').then(resolve); });
    return fulfillList(route, `User ${actor}`);
  });
  await page.goto('http://127.0.0.1:15173/queue-epoch');
  const panel = page.getByRole('region', { name: 'Заявки от факультетов' });
  await panel.getByRole('heading', { name: 'User A', exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Одобрить', exact: true }).click();
  await panel.getByRole('button', { name: 'Подтвердить одобрение', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Fixture actor"]').textContent === 'A');
  actor = 'B'; await page.getByRole('button', { name: 'Use B', exact: true }).click();
  await panel.getByRole('heading', { name: 'User B', exact: true }).waitFor();
  actor = 'A'; await page.getByRole('button', { name: 'Use A', exact: true }).click();
  await panel.getByRole('heading', { name: 'User A', exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Одобрить', exact: true }).click();
  await panel.getByRole('button', { name: 'Подтвердить одобрение', exact: true }).click();
  if (!oldPost || !newPost) throw new Error('Deferred decisions were not captured');
  await oldPost();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (!await panel.getByRole('button', { name: 'Подтвердить одобрение', exact: true }).isDisabled() || await panel.getByRole('alert').count()) throw new Error('Old epoch changed new decision state');
  await newPost();
  await panel.getByText('Загружаем заявки…', { exact: true }).waitFor();
  if (!oldRefresh) throw new Error('Post-success refresh was not deferred');
  actor = 'B'; await page.getByRole('button', { name: 'Use B', exact: true }).click();
  await panel.getByRole('heading', { name: 'User B', exact: true }).waitFor();
  await oldRefresh();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (await page.getByLabel('Fixture refreshes').textContent() !== '[]' || await panel.getByText('Old refresh', { exact: true }).count()
    || await panel.getByText('Решение сохранено.', { exact: false }).count()) throw new Error('Old refresh escaped its epoch');
  await panel.getByRole('textbox', { name: 'Имя, Telegram или факультет' }).fill('Секретное ФИО');
  denied = true;
  await panel.getByRole('button', { name: 'Применить фильтры', exact: true }).click();
  await panel.getByRole('alert').waitFor();
  if (await panel.getByRole('textbox', { name: 'Имя, Telegram или факультет' }).inputValue() !== '' || await panel.getByRole('heading', { name: 'User B', exact: true }).count()) throw new Error('Denied queue retained PII');
  return { passed: true, abaEpoch: true, staleRefreshBlocked: true, deniedPiiCleared: true };
}
