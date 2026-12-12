// playwright-cli run-code --filename scripts/verify-release-ui.js
// Synthetic, intercepted API only. Native Telegram/keyboard acceptance remains manual.
async page => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('https://telegram.org/js/telegram-web-app.js',route=>route.fulfill({body:'',contentType:'application/javascript'}));
  const state = {
    users: [{ id: 'a', username: 'synthetic_admin', realName: 'Синтетический администратор с очень длинным именем', role: 'admin', active: true, registered: true, competencies: ['Длинное название компетенции'], primaryCompetency: 'Длинное название компетенции' }],
    competencies: ['Длинное название компетенции'], faculties: [], facultyCompetencies: [],
    availabilities: {}, meetings: [], tasks: [], messages: {},
    events: [{ id: 'e', name: 'Мероприятие с очень длинным русским названием для проверки мобильного интерфейса', status: 'active' }],
    settings: { availabilityWeekCount: 5, availabilityActiveDays: [0,1,2,3,4,5,6], availabilityStartHour: 17, availabilityEndHour: 23, availabilityWeekNames: ['HIDDEN WEEK TITLE'], availabilityWeekDescriptions: ['HIDDEN WEEK DESCRIPTION'] },
  };
  for (let i = 1; i <= 5; i++) state.users.push({ ...state.users[0], id: `u${i}`, role: 'organizer', username: `synthetic_${i}`, realName: `Участник команды ${i}` });
  state.tasks = Array.from({ length: 6 }, (_, i) => ({ id: `t${i}`, title: `Подготовить площадку и материалы ${i + 1}`, description: 'Проверить оборудование и согласовать детали с командой.', deadline: '01.12.2030', assignedTo: ['a'], creatorId: 'a', competency: '', sow: '', tips: [], status: 'assigned', priority: 'normal' }));
  state.meetings = Array.from({ length: 3 }, (_, i) => ({ id: `m${i}`, title: `Собрание команды ${i + 1}`, date: '01.12.2030', time: '19:00', duration: 1, hostId: 'a', participants: 'all', status: 'scheduled', kind: 'meeting', type: 'general', attendeeIds: [] }));
  state.meetings[1].title = 'Длинное название встречи '.repeat(20);
  state.meetings[1].description = 'Описание встречи '.repeat(100);
  await page.unroute('**/api/**');
  await page.route('**/api/**', route => route.fulfill({ json: new URL(route.request().url()).pathname === '/api/state' ? state : { success: true } }));
  const results = [];
  const inspect = async name => {
    for (const [width, height] of [[320,740],[375,812],[390,844],[430,932],[768,1024],[1024,768],[1280,720],[1440,900],[1920,1080],[844,390]]) {
      await page.setViewportSize({ width, height });
      for (const dark of [false, true]) {
        await page.evaluate(dark => document.documentElement.classList.toggle('dark-theme', dark), dark);
        await page.evaluate(inset => document.documentElement.style.setProperty('--tg-content-safe-area-inset-top', `${inset}px`), width >= 1024 && height >= 600 ? 64 : 0);
        await page.evaluate(() => document.fonts.ready);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const header = await page.locator('header').evaluate(header => {
          const buttons = [...header.querySelectorAll('button')].map(button => button.getBoundingClientRect());
          const title = header.querySelector('h1');
          let offset = 0;
          const fits = title.textContent.split(' ').every(word => {
            const range = document.createRange();
            range.setStart(title.firstChild, offset); range.setEnd(title.firstChild, offset + word.length); offset += word.length + 1;
            const rects = [...range.getClientRects()];
            return rects.every(rect => rect.right <= title.getBoundingClientRect().right + 1) && new Set(rects.map(rect => Math.round(rect.y))).size === 1;
          });
          return { count: buttons.length, row: buttons.every(button => Math.abs(button.y-buttons[0].y)<1), height: header.getBoundingClientRect().height, compact: buttons.every(button => button.width <= 32 && button.height <= 32), grid: buttons.length === 4 && Math.abs(buttons[0].y-buttons[1].y)<1 && Math.abs(buttons[2].y-buttons[3].y)<1 && buttons[2].y >= buttons[0].bottom, fits };
        });
        const desktop = width >= 1024 && height >= 600;
        if (name === 'meetings' || name === 'suggestions-expanded') {
          const calendar = page.locator('.mega-team-calendar');
          const slots = await page.locator('.mega-best-slots').boundingBox();
          const toggleCalendar = calendar.locator('.mega-list-disclosure');
          await toggleCalendar.click();
          const expandedSlots = await page.locator('.mega-best-slots').boundingBox();
          await toggleCalendar.click();
          if (Math.abs(slots.height - expandedSlots.height) > 1) throw new Error('Expanding the calendar changes best slots height');
          if (desktop) {
            const table = await page.locator('.mega-team-calendar table').boundingBox();
            const disclosure = await page.locator('.mega-team-calendar > button').boundingBox();
            if (disclosure.y - table.y - table.height > 16) throw new Error('Empty space below calendar rows');
          }
        }
        if (name === 'tasks' || name === 'task-filters-expanded') {
          const sizes = await page.locator('.mega-task-action').evaluateAll(els => els.map(el => ({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height})));
          if (sizes.length !== 2 || Math.abs(sizes[0].height-sizes[1].height)>1 || Math.abs(sizes[0].width-sizes[1].width)>1) throw new Error('Task actions sizes differ');
        }
        if (!header.fits || header.count !== (state.users[0].role === 'admin' ? 4 : 3) || (state.users[0].role === 'admin' && (!(desktop ? header.row : header.grid) || !header.compact)) || (desktop && header.height > 64)) throw new Error(JSON.stringify({ name, width, header }));
        if (name === 'team' && await page.locator('.mega-team-card').count() !== (desktop ? 4 : 3)) throw new Error('Incorrect responsive team preview');
        if (name === 'meetings' && desktop) {
          const heights = await page.locator('.mega-meeting-card[data-expanded=false]').evaluateAll(cards => cards.map(card => card.getBoundingClientRect().height));
          if (!heights.length || heights.some(height => Math.abs(height - 304) > 1)) throw new Error('Meeting heights differ');
        }
        if (width >= 1024 && height >= 600) {
          const layout = await page.evaluate(() => {
            const nav = document.querySelector('nav').getBoundingClientRect(), main = document.querySelector('main').getBoundingClientRect();
            const buttons = [...document.querySelectorAll('nav button')].map(button => button.getBoundingClientRect());
            return { centered: Math.abs(nav.top + nav.height / 2 - innerHeight / 2) < 1, separated: nav.right <= main.left, vertical: buttons.every(button => Math.abs(button.left - buttons[0].left) < 1), wide: main.width > innerWidth * .65 };
          });
          if (!layout.centered || !layout.separated || !layout.vertical || !layout.wide) throw new Error(JSON.stringify({ name, width, layout }));
        }
        const outside = await page.evaluate(() => [...document.querySelectorAll('.mega-shell input:not(.sr-only),.mega-shell select,.mega-shell textarea,.mega-shell button,.mega-shell form,.mega-shell h1,.mega-shell h2')]
          .filter(el => { const r = el.getBoundingClientRect(); return r.width && r.height && getComputedStyle(el).visibility !== 'hidden' && (r.left < -1 || r.right > innerWidth + 1); })
          .map(el => `${el.tagName}:${el.getAttribute('aria-label') || el.textContent?.trim().slice(0,60)}`));
        results.push({ name, width, height, dark, outside });
        if (outside.length) throw new Error(JSON.stringify(results.at(-1)));
        if (width === 320 || width === 1440) {
          await page.evaluate(() => scrollTo(0,0));
          await page.screenshot({ path: `output/playwright/release/${name}-${width}-${dark ? 'dark' : 'light'}.png`, animations: 'disabled' });
          if (name === 'meetings') {
            await page.locator('.mega-team-calendar').scrollIntoViewIfNeeded();
            await page.screenshot({ path: `output/playwright/release/calendar-slots-${width}-${dark ? 'dark' : 'light'}.png`, animations: 'disabled' });
          }
        }
      }
    }
  };
  for (const tab of ['slots','meetings','tasks','team','faculties','profile']) {
    await page.goto(`http://127.0.0.1:15173/?tab=${tab}`);
    await page.locator('.mega-shell').waitFor();
    if (tab === 'meetings') {
      if (await page.getByRole('heading', { name: 'Календарь свободных дней', exact: true }).count()) throw new Error('Removed free-day calendar remains');
      const suggestions = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'Лучшие слоты' }) });
      if (await page.getByText('По всей команде — с причиной недоступности', {exact:true}).count()) throw new Error('Removed suggestion subtitle remains');
      if (await page.locator('.mega-team-calendar tbody tr').count() !== 5) throw new Error('Calendar preview must show five people');
      if (await suggestions.getAttribute('open') === null) throw new Error('Best slots must start expanded');
      await page.getByRole('button', { name: 'Найти', exact: true }).waitFor();
      await inspect('suggestions-expanded');
      await suggestions.locator('summary').focus(); await page.keyboard.press('Enter');
      if (await page.getByRole('button', { name: 'Найти', exact: true }).isVisible()) throw new Error('Best slots did not collapse with keyboard');
      await suggestions.locator('summary').click();
    }
    if (tab === 'slots') {
      if (await page.locator('.mega-week-title').count() || await page.getByRole('textbox', { name: 'Название недели', exact: true }).count()) throw new Error('Week metadata remains');
      if ((await page.locator('main').innerText()).includes('HIDDEN WEEK')) throw new Error('Saved week metadata remains visible');
      const aligned = await page.getByRole('button', { name: 'Я в ауте', exact: true }).first().evaluate(button => {
        const date = button.previousElementSibling.getBoundingClientRect(), action = button.getBoundingClientRect();
        return Math.abs(date.y + date.height/2 - action.y - action.height/2) < 1;
      });
      if (!aligned) throw new Error('Week date and out action misaligned');
    }
    if (tab === 'tasks') {
      const filters = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'Фильтры задач' }) });
      if (await filters.getAttribute('open') !== null) throw new Error('Task filters must start collapsed');
      if (await page.getByRole('radiogroup', { name: 'Фильтр задач по мероприятию' }).isVisible()) throw new Error('Task event filters visible while collapsed');
      await filters.locator('summary').focus(); await page.keyboard.press('Enter');
      await page.getByRole('radiogroup', { name: 'Фильтр задач по мероприятию' }).waitFor();
      await inspect('task-filters-expanded');
      const participation = page.getByRole('group', { name: 'Фильтр задач по участию', exact: true });
      await participation.getByRole('button', { name: 'Свободные', exact: true }).click();
      await filters.locator('summary').click();
      await filters.locator('summary').click();
      if (await participation.getByRole('button', { name: 'Свободные', exact: true }).getAttribute('aria-pressed') !== 'true') throw new Error('Task view lost after filter disclosure');
      await participation.getByRole('button', { name: 'Мои', exact: true }).click();
      await filters.locator('summary').click();
    }
    if (tab === 'profile') {
      for (const title of ['Статистика задач', 'Ритм недели']) if (await page.getByRole('heading', { name: title, exact: true }).count()) throw new Error('Profile statistics remain');
      if (await page.getByText('Статистика появится после первой назначенной или созданной задачи.', { exact: true }).count()) throw new Error('Profile statistics placeholder remains');
      await page.getByRole('button', { name: 'Редактировать', exact: true }).click();
      await page.getByRole('textbox', { name: 'Имя', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Отмена', exact: true }).click();
    }
    if (!await page.locator('header').getByRole('button', { name: 'Админская панель', exact: true }).isVisible()) throw new Error('Admin shortcut unavailable outside profile');
    await inspect(tab);
    if (tab === 'meetings') {
      await page.setViewportSize({width:1440,height:900});
      await page.locator('.mega-team-calendar').getByRole('button', {name:'Развернуть 1',exact:true}).click();
      if (await page.locator('.mega-team-calendar tbody tr').count() !== 6) throw new Error('Calendar did not expand');
      await page.locator('.mega-team-calendar').getByRole('button', {name:'Скрыть',exact:true}).click();
      if (await page.locator('.mega-team-calendar tbody tr').count() !== 5) throw new Error('Top collapse failed');
      await page.locator('.mega-team-calendar').getByRole('button', {name:'Развернуть 1',exact:true}).click();
      await page.locator('.mega-team-calendar').getByRole('button', {name:'Свернуть',exact:true}).click();
      const longCard = page.locator('.mega-meeting-card').nth(1);
      await longCard.getByRole('button',{name:'Раскрыть',exact:true}).click();
      if ((await longCard.boundingBox()).height <= 304) throw new Error('Meeting disclosure did not expand');
      if (Math.abs((await page.locator('.mega-meeting-card').first().boundingBox()).height - 304) > 1) throw new Error('Adjacent meeting expanded automatically');
      await longCard.getByRole('button',{name:'Скрыть подробности',exact:true}).click();
      await page.getByRole('button',{name:'Назначить событие',exact:true}).click();
      await inspect('meeting-form');
    }
    if (tab === 'tasks') {
      await page.getByRole('button',{name:'Создать задачу',exact:true}).click();
      await inspect('task-form');
    }
    if (tab === 'team') {
      await page.getByRole('button',{name:'Создать рассылку',exact:true}).click();
      await inspect('broadcast-form');
    }
    if (tab === 'profile') {
      await page.getByRole('button',{name:'Админская панель',exact:true}).click();
      for (const section of ['Мероприятия','Встречи','Команда','Слоты','Задачи','Факультеты']) {
        const target = page.getByRole('tab',{name:section,exact:true});
        await target.click(); await inspect(`admin-${section}`);
      }
    }
  }
  state.users[0].role = 'organizer';
  for (const tab of ['slots','faculties','tasks']) {
    await page.goto(`http://127.0.0.1:15173/?tab=${tab}`);
    await page.locator('.mega-shell').waitFor();
    if (await page.locator('header').getByRole('button', { name: 'Админская панель', exact: true }).count()) throw new Error('Admin shortcut on organizer account');
    await inspect(`organizer-${tab}`);
  }
  return { passed: true, cases: results.length, results };
}
