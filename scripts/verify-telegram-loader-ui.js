// Real App boot with a held/failed SDK; synthetic API and Telegram only.
async page => {
  await page.route('https://telegram-loader.test/**', async route => {
    const url = new URL(route.request().url());
    const response = await route.fetch({ url: `http://127.0.0.1:15173${url.pathname}${url.search}` });
    return route.fulfill({ response });
  });
  let sdkMode = 'held', fullscreenMode = 'supported', heldRoute, authRequests = 0;
  const sdk = () => `window.Telegram={WebApp:{initData:"synthetic-context",colorScheme:"dark",ready(){},expand(){},
    isVersionAtLeast(version){return version==="8.0" && ${fullscreenMode !== 'legacy'};},
    requestFullscreen(){window.fullscreenRequests=(window.fullscreenRequests||0)+1;
      if(${fullscreenMode === 'refused'})throw new Error("Fullscreen unavailable");}
  }};`;
  await page.route('https://telegram.org/js/telegram-web-app.js', route => {
    if (sdkMode === 'held') { heldRoute = route; return; }
    if (sdkMode === 'failed') return route.abort();
    return route.fulfill({ contentType: 'application/javascript', body: sdkMode === 'invalid' ? '' : sdk() });
  });
  await page.route('**/api/**', route => {
    if (new URL(route.request().url()).pathname === '/api/faculty/registration' && authRequests === 1) return route.fulfill({ json: { application: null } });
    authRequests++;
    if (new URL(route.request().url()).pathname !== '/api/user/get-or-create') throw new Error('Unexpected unauthenticated request');
    return route.fulfill({ json: { scope: 'onboarding' } });
  });
  await page.goto('https://telegram-loader.test/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('status', { name: 'Загрузка', exact: true }).waitFor();
  await page.getByText('Telegram не загрузился.', { exact: false }).waitFor({ timeout: 18_000 });
  if (!heldRoute || authRequests) throw new Error('Held SDK blocked UI or boot authenticated before SDK');
  await heldRoute.abort();
  sdkMode = 'failed';
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await page.getByText('Не удалось подключиться к Telegram.', { exact: false }).waitFor();
  if (authRequests) throw new Error('Failed SDK allowed authentication');
  sdkMode = 'invalid';
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await page.getByText('Не удалось загрузить Telegram.', { exact: false }).waitFor();
  if (authRequests) throw new Error('Invalid SDK allowed authentication');
  sdkMode = 'ok';
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await page.getByRole('heading', { name: 'Регистрация участника', exact: true }).waitFor();
  if (authRequests !== 1) throw new Error('Recovered SDK did not authenticate exactly once');
  if (!await page.evaluate(() => document.documentElement.classList.contains('dark-theme'))) throw new Error('Late SDK lost Telegram theme');
  if (await page.evaluate(() => window.fullscreenRequests) !== 1) throw new Error('Telegram boot did not request fullscreen');
  for (fullscreenMode of ['legacy', 'refused']) {
    authRequests = 0;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'Регистрация участника', exact: true }).waitFor();
    const requests = await page.evaluate(() => window.fullscreenRequests || 0);
    if (authRequests !== 1 || requests !== (fullscreenMode === 'legacy' ? 0 : 1)) {
      throw new Error(`Unexpected boot behavior with ${fullscreenMode} fullscreen`);
    }
  }
  return { passed: true, heldSdkVisible: true, noPrematureAuth: true, failedAndInvalidRetry: true, recovered: true, fullscreen: true };
}
