// Synthetic preview and intercepted API only; no real bot or application database.
async page => {
  page.on('dialog', dialog => dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss());
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '', contentType: 'application/javascript' }));
  await page.unroute('**/api/**');
  const state = {
    users: [
      { id: 'a', username: '@admin', realName: 'Администратор', role: 'admin', active: true, registered: true, telegramConnected: true },
      { id: 'b', username: '@invited', realName: 'Участник с длинным именем для проверки приглашения', role: 'organizer', active: true, registered: false, telegramConnected: false, telegramInviteVersion: 0 },
    ],
    competencies: [], facultyCompetencies: [], faculties: [], tasks: [], meetings: [], events: [], availabilities: {}, messages: {}, settings: { availabilityWeekCount: 2 },
  };
  const inviteUrl = `https://t.me/synthetic_test_bot?start=invite_${'A'.repeat(43)}`;
  let attempts = 0;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/state') return route.fulfill({ json: state });
    if (path === '/api/user/telegram-invite') {
      attempts++;
      if (attempts === 1) return route.fulfill({ status: 503, json: { error: 'Не удалось создать приглашение. Попробуй ещё раз.' } });
      const body = route.request().postDataJSON();
      if (body.userId !== 'b' || body.expectedVersion !== 0) throw new Error('Incorrect invitation request');
      state.users[1].telegramInviteVersion = 1;
      return route.fulfill({ json: { inviteUrl, version: 1, expiresAt: '2030-01-01T00:00:00.000Z' } });
    }
    return route.fulfill({ json: { success: true } });
  });
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('http://127.0.0.1:15173/?tab=profile');
  await page.getByRole('button', { name: 'Админская панель', exact: true }).click();
  await page.getByRole('button', { name: 'Подробнее', exact: true }).last().click();
  await page.getByRole('button', { name: 'Создать приглашение', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Не удалось создать приглашение' }).waitFor();
  if (!await page.evaluate(() => document.activeElement?.getAttribute('role') === 'alert')) throw new Error('Invitation error must receive focus');
  await page.getByRole('button', { name: 'Создать приглашение', exact: true }).click();
  const link = page.getByRole('textbox', { name: 'Личная ссылка для входа', exact: true });
  await link.waitFor();
  if (await link.inputValue() !== inviteUrl) throw new Error('Invitation link was not displayed');
  if (attempts !== 2) throw new Error('Unexpected automatic invitation retry');
  const measurements = [];
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: width === 320 ? 740 : 800 });
    for (const dark of [false, true]) {
      await page.evaluate(value => document.documentElement.classList.toggle('dark-theme', value), dark);
      const outside = await page.evaluate(() => [...document.querySelectorAll('.mega-shell input,.mega-shell button')].filter(element => {
        const box = element.getBoundingClientRect();
        return box.width && box.height && (box.left < -1 || box.right > innerWidth + 1);
      }).map(element => element.tagName));
      if (outside.length) throw new Error(`Invitation overflow: ${width}/${dark}`);
      await link.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `output/playwright/invite/${width}-${dark ? 'dark' : 'light'}.png`, fullPage: true, animations: 'disabled' });
      measurements.push({ width, dark, overflow: 0 });
    }
  }
  const persisted = await page.evaluate(() => [...Object.values(localStorage), ...Object.values(sessionStorage)]);
  if (JSON.stringify(persisted).includes(inviteUrl)) throw new Error('Invitation must not be cached');
  // Ordinary organizers can see team details, but cannot generate invitation links.
  state.users[0].role = 'organizer';
  await page.goto('http://127.0.0.1:15173/?tab=team');
  await page.getByRole('button', { name: 'Подробнее', exact: true }).last().click();
  if (await page.getByRole('button', { name: /Создать приглашение|Создать новую ссылку/ }).count()) throw new Error('Organizer can see invitation action');
  return { passed: true, attempts, measurements, organizerDenied: true };
}
