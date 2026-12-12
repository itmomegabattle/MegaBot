// Actual App, synthetic onboarding session/API only; no registration mutation.
async page => {
  await page.addInitScript(() => { window.Telegram = { WebApp: { initData: 'synthetic-onboarding', ready() {}, expand() {}, close() {} } }; });
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '', contentType: 'application/javascript' }));
  let status = null, fail = false, denied = false, intent = false, reads = 0;
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/user/get-or-create') {
      intent = route.request().postDataJSON().intent === 'faculty-registration';
      return route.fulfill({ json: { success: false, scope: 'onboarding' } });
    }
    if (path === '/api/faculty/registration') {
      reads++;
      return route.fulfill({ status: denied ? 401 : fail ? 503 : 200, json: { application: status === null ? null : { status: status === 'expired' ? 'draft' : status, expired: status === 'expired', rejectionReason: status === 'rejected' ? '<script>Проверь факультет</script>' : '' } } });
    }
    throw new Error(`Onboarding escaped its read scope: ${path}`);
  });
  await page.goto('http://127.0.0.1:15173/?registration=faculty&tab=team');
  await page.getByRole('heading', { name: 'Регистрация участника', exact: true }).waitFor();
  if (!intent) throw new Error('Explicit registration entry omitted intent');
  for (const [next, heading] of [['draft', 'Анкета не отправлена'], ['pending', 'Анкета на проверке'], ['rejected', 'Анкета отклонена'], ['expired', 'Срок анкеты истёк'], ['cancelled', 'Регистрация отменена'], ['approved', 'Регистрация одобрена']]) {
    status = next;
    await page.getByRole('button', { name: 'Обновить состояние', exact: true }).click();
    await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    if (next === 'rejected') {
      await page.getByText('<script>Проверь факультет</script>', { exact: true }).waitFor();
      for (const width of [320, 1024]) {
        await page.setViewportSize({ width, height: 900 });
        for (const dark of [false, true]) {
          await page.evaluate(dark => document.documentElement.classList.toggle('dark-theme', dark), dark);
          await page.waitForFunction(width => innerWidth === width && document.documentElement.scrollWidth <= width + 1, width, { timeout: 3_000 })
            .catch(error => { throw new Error(`Onboarding overflow at ${width}px`, { cause: error }); });
          await page.screenshot({ path: `output/playwright/faculty-onboarding-${width}-${dark}.png` });
        }
      }
    }
  }
  fail = true;
  await page.getByRole('button', { name: 'Обновить состояние', exact: true }).click();
  await page.getByRole('button', { name: 'Повторить загрузку', exact: true }).waitFor();
  if (await page.getByRole('button', { name: 'Перейти к задачам', exact: true }).count()) throw new Error('Failed reload retains old approval');
  fail = false; denied = true;
  await page.getByRole('button', { name: 'Повторить загрузку', exact: true }).click();
  await page.getByRole('heading', { name: 'Подтверди вход заново', exact: true }).waitFor();
  if (await page.getByRole('button', { name: 'Команда', exact: true }).count() || await page.getByRole('textbox').count()) throw new Error('Onboarding exposes core/editor');
  return { passed: true, reads, statuses: 7, failClosed: true, botOnlyInput: true };
}
