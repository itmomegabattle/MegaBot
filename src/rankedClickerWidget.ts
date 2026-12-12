export const rankedClickerWidget = String.raw`<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 12px; background: #e3ebf3; color: #061222; font: 14px system-ui, sans-serif; }
  header { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 10px; }
  h2 { font-size: 17px; margin: 0; }
  #rank { color: #60309c; background: #fff; padding: 4px 8px; border-radius: 8px; white-space: nowrap; }
  button { font: inherit; font-weight: 700; border: 1px solid #70869c; border-radius: 8px; background: #fff; color: #005bc4; cursor: pointer; }
  button:disabled { background: #edf1f5; color: #4d647a; cursor: default; }
  button:active:not(:disabled) { background: #deebfb; }
  #tap { position: relative; display: block; width: 100%; min-height: 132px; background: #0069e0; color: #fff; border: 0; user-select: none; }
  #tap:active { background: #0058bd; }
  #balance { display: block; font-size: 32px; line-height: 1.2; font-variant-numeric: tabular-nums; }
  #gain { position: absolute; top: 10px; left: 12px; }
  .shop { margin-top: 10px; padding: 0 8px; border-radius: 8px; background: #fff; }
  .row { display: grid; grid-template-columns: minmax(0, 1fr) 78px; align-items: center; gap: 6px; padding: 7px 0; }
  .row + .row { border-top: 1px solid #e3ebf3; }
  .row button { min-height: 42px; padding: 5px 7px; }
  .row:first-child small { text-align: center; }
  small { display: block; color: #4d647a; }
  #start { width: 100%; min-height: 44px; margin-top: 8px; }
  #sync, #stats { margin: 8px 0 0; color: #4d647a; }
  #leaders { margin-top: 8px; padding: 6px 8px; background: #fff; border-radius: 8px; }
  #leaders ol { margin: 6px 0; padding: 0; list-style: none; }
  #leaders li { padding: 7px 0; overflow-wrap: anywhere; }
  #leaders nav { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
  #leaders button, #show-rank { min-height: 40px; padding: 5px 8px; }
  #show-rank { width: 100%; margin-top: 8px; }
  [hidden] { display: none; }
</style>
<header><h2>МегаКликер</h2><b id="rank">Ранг 1</b></header>
<section id="game">
<button id="tap" type="button"><span id="gain" title="Монет за клик">+1</span><strong id="balance">0</strong><span>монет</span></button>
<section class="shop" aria-label="Прокачка">
  <div class="row"><span></span><small>Улучшить</small></div>
  <div class="row"><div><b>Сила тапа</b><small id="power-info"></small></div><button id="power" type="button"></button></div>
  <div class="row"><div><b>Время автокликера</b><small id="auto-info"></small></div><button id="auto" type="button"></button></div>
  <div class="row"><div><b>Скорость автокликера</b><small id="speed-info"></small></div><button id="speed" type="button"></button></div>
  <div class="row"><div><b>Повысить ранг</b><small id="rank-info"></small></div><button id="buy-rank" type="button"></button></div>
</section>
<button id="start" type="button"></button>
<small id="stats"></small>
<button id="show-rank" type="button">Общий рейтинг</button>
</section>
<section id="leaders" hidden>
  <header><h2>Общий рейтинг</h2><button id="back" type="button">Назад</button></header>
  <small id="place">Рейтинг появится после синхронизации</small>
  <ol id="top"></ol>
  <nav><button id="prev" type="button">Пред.</button><small id="page"></small><button id="next" type="button">След.</button></nav>
</section>
<small id="sync" aria-live="polite">Рейтинг обновляется раз в сутки</small>
<script>
  const el = id => document.getElementById(id);
  function fmt(n) {
    if (n < 1000) return String(n);
    if (n < 1000000) return Math.floor(n / 100) / 10 + 'к';
    return Math.floor(n / 100000) / 10 + 'кк';
  }
  const key = 'megaclicker-offline';
  const api = window.TelegramWidget;
  const state = { coins: 0, total: 0, taps: 0, revision: 0, power: 1, auto: 1, speed: 2, rank: 1, end: 0, next: 0, rate: 0, readyAt: 0 };
  const rankPrices = [10000, 50000, 200000, 750000, 2500000, 8000000, 25000000, 75000000, 200000000];
  const cooldown = 3600000;
  let board, upload, lastAttempt = -1;
  try { Object.assign(state, JSON.parse(api?.chatData || 'null')); } catch {}
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    Object.assign(state, saved?.state);
    board = saved?.board;
    upload = saved?.upload;
    lastAttempt = saved?.lastAttempt ?? -1;
  } catch {}
  state.auto = Math.max(1, state.auto);
  function save() {
    try { localStorage.setItem(key, JSON.stringify({ state, board, upload, lastAttempt })); } catch {}
  }

  const duration = () => 15 + 5 * Math.max(0, state.auto - 1);
  function powerPrice() {
    const upgrades = state.power - 1;
    return state.power < 24 ? 100 + 45 * upgrades + 10 * upgrades ** 2 : null;
  }
  const autoPrice = () => state.auto < 16 ? 900 * 2 ** (state.auto - 1) : null;
  const speedPrice = () => state.speed < 16 ? 1500 * 2 ** (state.speed - 2) : null;
  const rankPrice = () => rankPrices[state.rank - 1] ?? null;

  function settle(now) {
    if (!state.next || state.next > now) return;
    const seconds = 1 + Math.floor((Math.min(now, state.end) - state.next) / 1000);
    state.coins += seconds * state.rate;
    state.total += seconds * state.rate;
    state.next += seconds * 1000;
    if (state.next > state.end) state.next = 0;
    save();
  }

  function priceButton(id, price, locked = false) {
    const button = el(id);
    button.textContent = price === null ? 'Макс.' : fmt(price) + ' мон.';
    button.disabled = locked || price === null || state.coins < price;
  }

  function draw(now) {
    const active = now < state.end;
    const wait = Math.max(0, Math.ceil((state.readyAt - now) / 1000));
    const waitText = Math.floor(wait / 60) + ':' + String(wait % 60).padStart(2, '0');
    el('balance').textContent = fmt(state.coins);
    el('stats').textContent = 'Всего: ' + fmt(state.total) + ' мон. · Тапов: ' + fmt(state.taps);
    el('gain').textContent = '+' + state.power;
    el('rank').textContent = 'Ранг ' + state.rank;
    el('power-info').textContent = state.power + ' мон. за тап';
    el('auto-info').textContent = duration() + ' с · +5 с за улучшение';
    el('speed-info').textContent = state.speed + ' тапа/с · +1 за улучшение';
    el('rank-info').textContent = rankPrice() === null ? 'Высший ранг' : 'Ранг ' + (state.rank + 1);
    priceButton('power', powerPrice());
    priceButton('auto', autoPrice(), active);
    priceButton('speed', speedPrice(), active);
    priceButton('buy-rank', rankPrice());
    el('start').disabled = active || wait > 0;
    el('start').textContent = wait ? 'Перезарядка · ' + waitText : 'Запустить автокликер';
  }

  function buy(id, field, priceFor) {
    el(id).addEventListener('click', () => {
      const now = Date.now();
      settle(now);
      const price = priceFor();
      if (price === null || state.coins < price || ((field === 'auto' || field === 'speed') && now < state.end)) return;
      state.coins -= price;
      state[field] += 1;
      save();
      draw(now);
    });
  }
  buy('power', 'power', powerPrice);
  buy('auto', 'auto', autoPrice);
  buy('speed', 'speed', speedPrice);
  buy('buy-rank', 'rank', rankPrice);

  el('tap').addEventListener('click', () => {
    const now = Date.now();
    settle(now);
    state.coins += state.power;
    state.total += state.power;
    state.taps++;
    save();
    draw(now);
  });
  el('start').addEventListener('click', () => {
    const now = Date.now();
    settle(now);
    if (now < state.readyAt || now < state.end) return;
    state.end = now + duration() * 1000;
    state.readyAt = now + cooldown;
    state.next = now + 1000;
    state.rate = state.speed * state.power;
    save();
    draw(now);
  });

  function refresh() {
    const now = Date.now();
    settle(now);
    draw(now);
  }
  const day = now => Math.floor((now + 10800000) / 86400000);
  let busy = false;
  function drawBoard() {
    el('prev').disabled = busy || !board || board.page === 0;
    el('next').disabled = busy || !board || board.page + 1 >= board.pages;
    if (!board) return;
    el('place').textContent = board.place ? 'Твоё место: ' + board.place + ' из ' + board.players
      : 'Твоё место появится в следующем рейтинге';
    el('page').textContent = (board.page + 1) + ' / ' + board.pages;
    el('top').replaceChildren(...board.leaders.map(([name, rank, total], index) => {
      const row = document.createElement('li');
      row.textContent = (board.page * 5 + index + 1) + '. ' + name + ' · ранг ' + rank + ' · ' + fmt(total) + ' мон.';
      return row;
    }));
  }

  async function request(data, daily = false) {
    if (!api || busy) return;
    busy = true;
    drawBoard();
    try {
      const { result } = await api.request(data);
      const response = JSON.parse(result);
      if (!response?.board) throw Error('no board');
      board = response.board;
      if (daily) {
        upload = undefined;
        if (response.checkpoint && !response.error) state.revision = response.checkpoint.revision;
        if (response.checkpoint && response.error && state.total === 0 && !state.readyAt) {
          Object.assign(state, response.checkpoint);
        }
        el('sync').textContent = response.error === 'conflict' && state.total !== response.checkpoint?.total
          ? 'На сервере другой прогресс. Локальный счёт сохранён.'
          : response.error === 'invalid' ? 'Не удалось сохранить статистику. Игра доступна.'
          : 'Рейтинг обновляется раз в сутки';
      }
      save();
      refresh();
    } catch {
      el('sync').textContent = 'Рейтинг пока недоступен. Игра работает.';
    } finally {
      busy = false;
      drawBoard();
    }
  }

  function dailySync(now) {
    if (!api || busy || document.hidden || now < state.end || lastAttempt === day(now)) return;
    lastAttempt = day(now);
    const checkpoint = [state.revision, state.coins, state.total, state.taps, state.power,
      state.auto, state.speed, state.rank, Math.ceil(state.readyAt / 1000)];
    upload ||= 'mc:d.' + checkpoint.map(value => value.toString(36)).join('.');
    save();
    request(upload, true);
  }

  el('show-rank').addEventListener('click', () => {
    el('game').hidden = true;
    el('leaders').hidden = false;
    drawBoard();
  });
  el('back').addEventListener('click', () => {
    el('leaders').hidden = true;
    el('game').hidden = false;
  });
  el('prev').addEventListener('click', () => { if (board?.page > 0) request('mc:b:' + (board.page - 1)); });
  el('next').addEventListener('click', () => { if (board && board.page + 1 < board.pages) request('mc:b:' + (board.page + 1)); });

  refresh();
  drawBoard();
  dailySync(Date.now());
  setInterval(() => {
    const now = Date.now();
    if (state.next || (state.end && el('start').disabled)) refresh();
    dailySync(now);
  }, 1000);
</script>`;
