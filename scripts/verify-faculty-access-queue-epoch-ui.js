async page => {
  await page.route('**/access-epoch', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div><script src="/access-epoch.js"></script>' }));
  await page.route('**/access-epoch.js', route => route.fulfill({ contentType: 'application/javascript', path: 'output/playwright/access-epoch.js' }));
  await page.addInitScript(() => { const original = window.fetch; window.fetch = (url, init) => original(url, { ...init, signal: undefined }); });
  const pending = [];
  const role = { id: 'target', label: 'Световик', active: true };
  const entry = { id: 'request', version: 1, status: 'pending', faculty: { id: 'new', name: 'Второй' }, role, currentRoleIds: [], user: { id: 'member', realName: 'PRIVATE APPLICANT', username: '@member', facultyId: 'old', competencies: [], primaryCompetency: '', active: true } };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/mf/roles') return route.fulfill({ json: { roles: [role] } });
    if (path === '/api/mf/access-changes') return route.fulfill({ json: { initialized: true, total: 1, requests: [entry], nextOffset: null } });
    return new Promise(resolve => pending.push((status, json) => route.fulfill({ status, json }).then(resolve)));
  });
  await page.goto('http://127.0.0.1:15173/access-epoch');
  async function submit() {
    await page.getByRole('button', { name: 'Одобрить изменение', exact: true }).click();
    await page.getByRole('button', { name: 'Подтвердить изменение доступа', exact: true }).click();
    await page.locator('button[aria-busy="true"]').waitFor();
  }
  const drain = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await submit();
  await page.getByRole('button', { name: 'Use B', exact: true }).click();
  await page.getByRole('button', { name: 'Одобрить изменение', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Use A', exact: true }).click();
  await submit();
  await pending[0](503, {}); await drain();
  if (await page.getByRole('button', { name: 'Повторить решение доступа', exact: true }).count() || !await page.getByRole('button', { name: 'Подтвердить изменение доступа', exact: true }).isDisabled()) throw new Error('Old ABA response changed new decision lock');
  await pending[1](200, { success: true, status: 'approved' });
  await page.getByRole('button', { name: 'Одобрить изменение', exact: true }).waitFor();
  await drain();
  if (await page.getByLabel('Refreshes').textContent() !== '["A"]') throw new Error('Current decision refresh missing');
  await submit();
  await page.getByRole('button', { name: 'Toggle admin', exact: true }).click();
  await pending[2](200, { success: true, status: 'approved' }); await drain();
  if (await page.getByText('PRIVATE APPLICANT', { exact: true }).count() || await page.getByLabel('Refreshes').textContent() !== '["A"]') throw new Error('Old decision reappeared after authority loss');
  return { passed: true, aba: true, lateSuccess: true, roleLoss: true };
}
