async page => {
  await page.route('**/miniapp-epoch', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div><script src="/miniapp-epoch.js"></script>' }));
  await page.route('**/miniapp-epoch.js', route => route.fulfill({ contentType: 'application/javascript', path: 'output/playwright/miniapp-epoch.js' }));
  await page.addInitScript(() => {
    const original = window.fetch;
    window.pendingTransport = []; window.transportCount = 0;
    window.fetch = (url, init) => {
      if (url === '/api/user/add') {
        window.transportCount++;
        return new Promise((resolve, reject) => window.pendingTransport.push({ resolve, reject }));
      }
      return original(url, { ...init, signal: undefined });
    };
  });
  const pending = [];
  let clears = 0;
  const restoreRequests = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/user/restore') restoreRequests.push(route.request().postDataJSON());
    if (path === '/api/meeting/update' || path === '/api/task/archive/preview') return new Promise(resolve => pending.push(json => route.fulfill({ json }).then(resolve)));
    if (path === '/api/task/archive/clear') clears++;
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('http://127.0.0.1:15173/miniapp-epoch');
  const tab = name => page.getByRole('tab', { name, exact: true });
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const edit = async title => {
    await tab('Встречи').click();
    await page.getByRole('button', { name: 'Редактировать встречу Synthetic meeting', exact: true }).click();
    await page.getByRole('textbox', { name: 'Название', exact: true }).fill(title);
  };
  await edit('PRIVATE OLD DRAFT');
  await page.getByRole('button', { name: 'Сохранить встречу', exact: true }).click();
  await page.getByRole('button', { name: 'Сохраняю...', exact: true }).waitFor();
  if (pending.length !== 1) throw new Error('Old meeting save not held');
  await page.getByRole('button', { name: 'Next session', exact: true }).click();
  await edit('PRIVATE NEW DRAFT');
  const draftBefore = await page.evaluate(() => Object.entries(sessionStorage).find(([key]) => key.includes(':meeting:m:'))?.[1]);
  if (!draftBefore?.includes('PRIVATE NEW DRAFT')) throw new Error('New same-actor draft not persisted');
  await pending[0]({ success: true });
  await settle();
  const draftAfter = await page.evaluate(() => Object.entries(sessionStorage).find(([key]) => key.includes(':meeting:m:'))?.[1]);
  if (draftAfter !== draftBefore || await page.getByLabel('Refreshes').textContent() !== '0') throw new Error('Old save removed new draft/refreshed');
  await page.getByRole('textbox', { name: 'Название', exact: true }).fill('CURRENT CONFIRMED');
  await page.getByRole('button', { name: 'Сохранить встречу', exact: true }).click();
  await page.getByRole('button', { name: 'Сохраняю...', exact: true }).waitFor();
  await pending[1]({ success: true });
  await page.getByRole('textbox', { name: 'Название', exact: true }).waitFor({ state: 'hidden' });
  if (await page.getByLabel('Refreshes').textContent() !== '1') throw new Error('Current save did not refresh');
  // A delayed preview must not open a confirmation or issue its destructive second request.
  await tab('Задачи').click();
  await page.getByRole('button', { name: 'Удалить архив · 0', exact: true }).click();
  let dialogs = 0;
  page.on('dialog', async dialog => { dialogs++; await dialog.accept(); });
  await page.getByRole('button', { name: 'Next session', exact: true }).click();
  await pending[2]({ count: 1, completedCount: 1, cancelledCount: 0, taskIds: ['old'] });
  await settle();
  if (dialogs || clears) throw new Error('Old preview continued to confirmation/clear');
  // An old idempotent add transport rejection must not repeat using the new session.
  await tab('Команда').click();
  await page.getByRole('button', { name: 'Добавить человека', exact: true }).click();
  const form = page.locator('form').filter({ has: page.getByRole('textbox', { name: 'Имя', exact: true }) });
  await form.getByRole('textbox', { name: 'Имя', exact: true }).fill('Synthetic Member');
  await form.getByRole('textbox', { name: 'Telegram', exact: true }).fill('@synthetic_member');
  await form.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.waitForFunction(() => window.pendingTransport.length === 1);
  await page.getByRole('button', { name: 'Next session', exact: true }).click();
  await page.evaluate(() => window.pendingTransport[0].reject(new Error('Synthetic old transport')));
  await settle();
  if (await page.evaluate(() => window.transportCount) !== 1) throw new Error('Old idempotent command retried');
  // Server refusals and invalid success bodies must remain visible with the draft intact.
  await page.getByRole('button', { name: 'Добавить человека', exact: true }).click();
  await form.getByRole('textbox', { name: 'Имя', exact: true }).fill('Synthetic Member');
  await form.getByRole('textbox', { name: 'Telegram', exact: true }).fill('@synthetic_member');
  await form.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.waitForFunction(() => window.pendingTransport.length === 2);
  await page.evaluate(() => window.pendingTransport[1].resolve(new Response(JSON.stringify({ error: 'Этот username уже занят' }), { status: 400 })));
  await page.getByRole('alert').filter({ hasText: 'Этот username уже занят' }).waitFor();
  if (await form.getByRole('textbox', { name: 'Имя', exact: true }).inputValue() !== 'Synthetic Member') throw new Error('Refusal lost member draft');
  await form.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.waitForFunction(() => window.pendingTransport.length === 3);
  await page.evaluate(() => window.pendingTransport[2].resolve(new Response('{}', { status: 200 })));
  await page.getByRole('alert').filter({ hasText: 'Сервер не подтвердил добавление' }).waitFor();
  await form.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.waitForFunction(() => window.pendingTransport.length === 4);
  await page.evaluate(() => window.pendingTransport[3].resolve(new Response(JSON.stringify({ success: true, user: { id: 'new' } }), { status: 200 })));
  await form.waitFor({ state: 'hidden' });
  if (await page.getByLabel('Refreshes').textContent() !== '2') throw new Error('Confirmed member did not refresh');
  await page.getByRole('button', { name: 'View admin', exact: true }).click();
  await page.getByPlaceholder('Имя, фамилия или @username', { exact: true }).fill('@disabled');
  await page.getByText('@disabled · Участник отключён', { exact: true }).waitFor();
  if (await page.getByText('Никого не найдено', { exact: true }).count()) throw new Error('Inactive match hidden behind empty result');
  await page.evaluate(() => { window.confirm = () => false; });
  await page.getByRole('button', { name: 'Восстановить участника', exact: true }).click();
  if (restoreRequests.length) throw new Error('Cancelled restoration issued a mutation');
  await page.evaluate(() => { window.confirm = () => true; });
  await page.getByRole('button', { name: 'Восстановить участника', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Refreshes"]')?.textContent === '3');
  if (restoreRequests.length !== 1 || restoreRequests[0].userId !== 'disabled' || restoreRequests[0].confirmed !== true
    || restoreRequests[0].expectedDeactivatedAt !== '2026-11-03T09:00:00.000Z') throw new Error('Restore lost selected user/current generation/confirmation');
  return { passed: true, sameActorNewDraftPreserved: true, currentSave: true, delayedPreviewBlocked: true, lateRetryBlocked: true, inactiveSearchAndRestore: true };
}
