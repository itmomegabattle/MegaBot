async page => {
  await page.route('**/editor-epoch', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div><script src="/editor-epoch.js"></script>' }));
  await page.route('**/editor-epoch.js', route => route.fulfill({ contentType: 'application/javascript', path: 'output/playwright/editor-epoch.js' }));
  await page.addInitScript(() => { const original = window.fetch; window.fetch = (url, init) => original(url, { ...init, signal: undefined }); });
  const pending = [];
  await page.route('**/api/**', route => {
    if (new URL(route.request().url()).pathname !== '/api/faculty/user/update') return route.fulfill({ json: { success: true } });
    return new Promise(resolve => pending.push((status, json) => route.fulfill({ status, json }).then(resolve)));
  });
  await page.goto('http://127.0.0.1:15173/editor-epoch');
  const edit = () => page.getByRole('button', { name: 'Изменить участника', exact: true });
  const save = () => page.getByRole('button', { name: 'Сохранить', exact: true });
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const submit = async name => {
    const count = pending.length;
    await edit().click();
    await page.getByRole('textbox', { name: 'Имя', exact: true }).fill(name);
    await save().click();
    await page.getByRole('button', { name: 'Сохраняем…', exact: true }).waitFor();
    if (pending.length !== count + 1) throw new Error('Deferred save not captured');
  };
  await submit('PRIVATE OLD A');
  await page.getByRole('button', { name: 'Use B', exact: true }).click();
  await edit().waitFor();
  if (await page.getByRole('textbox', { name: 'Имя', exact: true }).count()) throw new Error('Actor B sees old draft');
  await page.getByRole('button', { name: 'Use A', exact: true }).click();
  await submit('PRIVATE NEW A');
  await pending[0](409, { error: 'PRIVATE OLD ERROR' });
  await settle();
  if (!await page.getByRole('button', { name: 'Сохраняем…', exact: true }).isDisabled()
    || await page.getByText('PRIVATE OLD ERROR', { exact: true }).count()) throw new Error('Old ABA response changed new save');
  await pending[1](200, { success: true });
  await edit().waitFor();
  if (await page.getByLabel('Fixture refreshes').textContent() !== '["A:admin"]') throw new Error('Current success did not refresh exactly once');
  await submit('PRIVATE STALE SUCCESS');
  await page.getByRole('button', { name: 'Use B', exact: true }).click();
  await edit().waitFor();
  await pending[2](200, { success: true });
  await settle();
  if (await page.getByLabel('Fixture refreshes').textContent() !== '["A:admin"]') throw new Error('Old success refreshed another actor');
  await page.getByRole('button', { name: 'Use A', exact: true }).click();
  await submit('PRIVATE ROLE CHANGE');
  await page.getByRole('button', { name: 'Use A organizer', exact: true }).click();
  await edit().waitFor({ state: 'hidden' });
  await pending[3](503, { error: 'PRIVATE OLD ROLE ERROR' });
  await settle();
  if (await page.getByRole('textbox', { name: 'Имя', exact: true }).count() || await page.getByRole('button', { name: 'Обновить приложение', exact: true }).count()) throw new Error('Old authority response leaked editor/lock UI');
  if (await page.evaluate(() => Object.values(sessionStorage).some(value => value.includes('PRIVATE ')))) throw new Error('Private editor draft reached storage');
  return { passed: true, posts: pending.length, aba: true, staleSuccess: true, sameIdRoleChange: true };
}
