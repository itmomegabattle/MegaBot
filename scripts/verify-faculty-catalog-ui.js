// Synthetic UI only; API interception prevents bot/database access.
async page => {
  const name = 'Хэлпер по постановке и хореографии';
  const state = {
    users: [{ id: 'a', username: '@admin', realName: 'Администратор', role: 'admin', registered: true, active: true },
      { id: 'f_user', username: '@faculty_user', realName: 'Участник факультета', role: 'faculty_helper', registered: true, active: true, facultyId: 'f', competencies: ['Световик', name], primaryCompetency: name }],
    competencies: [], facultyCompetencies: [name, 'Световик', 'Экранщик'], faculties: [{ id: 'f', name: 'Факультет' }],
    tasks: [], meetings: [], events: [], availabilities: {}, messages: {}, settings: { availabilityWeekCount: 2 },
  };
  let archives = 0;
  const edits = [];
  let releaseUncertain;
  // CLI surfaces native dialogs separately; capture the confirm argument in this synthetic harness.
  await page.addInitScript(() => { window.confirm = message => { window.__catalogConfirm = message; return true; }; });
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '', contentType: 'application/javascript' }));
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/state') return route.fulfill({ json: state });
    if (path === '/api/faculty/user/update') {
      const body = route.request().postDataJSON();
      edits.push(body);
      if (edits.length === 3) return route.fulfill({ status: 400, json: { error: 'Проверь имя участника' } });
      if (edits.length === 4) {
        await new Promise(resolve => { releaseUncertain = resolve; });
        return route.fulfill({ status: 503, json: { error: 'Synthetic uncertain result' } });
      }
      if (edits.length === 5) return route.fulfill({ status: 403, json: { error: 'Synthetic denied' } });
      Object.assign(state.users[1], body, { primaryCompetency: body.competencies[0] || '' });
    }
    if (path === '/api/faculty/competency/delete') {
      const body = route.request().postDataJSON();
      if (body.requesterId !== 'a' || body.name !== name) throw new Error('Incorrect legacy archive request');
      archives++;
      state.facultyCompetencies = state.facultyCompetencies.filter(item => item !== name);
    }
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('http://127.0.0.1:15173/?tab=profile');
  await page.getByRole('button', { name: 'Админская панель', exact: true }).click();
  await page.getByRole('tab', { name: 'Факультеты', exact: true }).click();
  const card = page.getByRole('heading', { name: 'Компетенции факультетов', exact: true }).locator('..').locator('..');
  const archive = page.getByRole('button', { name: `Скрыть роль «${name}» из выбора`, exact: true });
  await archive.waitFor();
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle('dark-theme', dark), dark);
      await card.scrollIntoViewIfNeeded();
      const bounds = await card.evaluate(async element => {
        await document.fonts.ready;
        return { viewport: innerWidth, content: element.scrollWidth, available: element.clientWidth };
      });
      if (bounds.viewport !== width || bounds.content > bounds.available + 1) throw new Error(`Catalog card overflow at ${width}px: ${JSON.stringify(bounds)}`);
      await card.screenshot({ path: `output/playwright/catalog-${width}-${dark ? 'dark' : 'light'}.png`, animations: 'disabled' });
    }
  }
  const refreshed = page.waitForResponse(response => response.url().endsWith('/api/state'));
  await archive.click();
  await refreshed;
  await archive.waitFor({ state: 'hidden' });
  if (await page.evaluate(() => window.__catalogConfirm) !== `Скрыть роль «${name}» из списка выбора? Прежние назначения участников сохранятся.`) throw new Error('Archive consequence is unclear');
  if (archives !== 1 || await archive.count()) throw new Error('Archive did not refresh the active catalog');
  await page.getByRole('button', { name: 'МФ', exact: true }).click();
  await page.getByRole('button', { name: 'Изменить участника', exact: true }).click();
  const primary = page.getByRole('combobox', { name: 'Основная роль факультета', exact: true });
  if (await primary.inputValue() !== name) throw new Error('Archived primary role disappeared');
  if (!await primary.locator('option:checked').textContent().then(text => text.includes('архивная'))) throw new Error('Archive status is unclear');
  const editor = primary.locator('..').locator('..').locator('..');
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle('dark-theme', dark), dark);
      const bounds = await editor.evaluate(async element => {
        await document.fonts.ready;
        return { viewport: innerWidth, content: element.scrollWidth, available: element.clientWidth };
      });
      if (bounds.viewport !== width || bounds.content > bounds.available + 1) throw new Error(`Faculty editor overflow at ${width}px: ${JSON.stringify(bounds)}`);
      await editor.screenshot({ path: `output/playwright/faculty-editor-${width}-${dark ? 'dark' : 'light'}.png`, animations: 'disabled' });
    }
  }
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await page.getByRole('button', { name: 'Изменить участника', exact: true }).waitFor();
  if (edits.length !== 1 || JSON.stringify(edits[0].competencies) !== JSON.stringify([name, 'Световик'])) throw new Error('Unchanged edit dropped archived/additional roles');
  await page.getByRole('button', { name: 'Изменить участника', exact: true }).click();
  await primary.selectOption('Экранщик');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await page.getByRole('button', { name: 'Изменить участника', exact: true }).waitFor();
  if (edits.length !== 2 || JSON.stringify(edits[1].competencies) !== JSON.stringify(['Экранщик', 'Световик'])) throw new Error('Changing primary role dropped an additional membership');
  await page.getByRole('button', { name: 'Изменить участника', exact: true }).click();
  await page.getByRole('textbox', { name: 'Имя', exact: true }).fill('Исправленное имя');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await page.getByText('Проверь имя участника', { exact: true }).waitFor();
  if (await page.getByRole('textbox', { name: 'Имя', exact: true }).inputValue() !== 'Исправленное имя') throw new Error('Validation failure lost the draft');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await page.getByRole('button', { name: 'Сохраняем…', exact: true }).waitFor();
  if (!await page.getByRole('button', { name: 'Отмена', exact: true }).isDisabled()) throw new Error('Pending save allows switching editors');
  await page.getByRole('button', { name: 'Сохраняем…', exact: true }).evaluate(button => { button.click(); button.click(); });
  if (edits.length !== 4) throw new Error('Pending save submitted twice');
  releaseUncertain();
  await page.getByText('Не удалось подтвердить сохранение. Обнови приложение и проверь карточку перед повтором.', { exact: true }).waitFor();
  if (!await page.getByRole('button', { name: 'Сохранить', exact: true }).isDisabled()) throw new Error('Uncertain result can be blindly retried');
  await page.getByRole('button', { name: 'Обновить приложение', exact: true }).click();
  await page.getByRole('button', { name: 'МФ', exact: true }).click();
  await page.getByRole('button', { name: 'Изменить участника', exact: true }).click();
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await page.getByText('Доступ изменился. Обнови приложение, чтобы подтвердить вход.', { exact: true }).waitFor();
  if (await page.getByRole('textbox', { name: 'Имя', exact: true }).count()) throw new Error('Denied editor retains private draft fields');
  return { passed: true, archives, responsive: [320, 1024], themes: ['light', 'dark'] };
}
