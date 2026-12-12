export interface ClickerPlayer {
  name: string;
  coins: number;
  total: number;
  taps: number;
  power: number;
  durationLevel: number;
  speed: number;
  rank: number;
  revision: number;
  lastOperation?: string;
  nextAuto: number;
  autoEnd: number;
  autoTick: number;
  autoRate: number;
  tapCredit: number;
  tapTime: number;
  dailySyncAt?: number;
}

export type ClickerBoard = { day: number; rows: { id: string; name: string; rank: number; total: number }[] };
export const clickerDay = (now: number) => Math.floor((now + 10800000) / 86400000);

export function clickerBoard(players: Record<string, ClickerPlayer>, now: number): ClickerBoard {
  return { day: clickerDay(now), rows: Object.entries(players).map(([id, player]) => ({
    id, name: player.name, rank: player.rank, total: player.total + accrued(player, now) * player.autoRate,
  })).sort((a, b) => b.rank - a.rank || b.total - a.total || a.id.localeCompare(b.id)) };
}

export function clickerBoardPage(board: ClickerBoard, id: string, requestedPage: number) {
  const pages = Math.max(1, Math.ceil(board.rows.length / 5));
  const page = Math.min(requestedPage, pages - 1);
  return {
    day: board.day, page, pages, players: board.rows.length,
    place: board.rows.findIndex(row => row.id === id) + 1,
    leaders: board.rows.slice(page * 5, page * 5 + 5).map(row => [row.name, row.rank, row.total]),
  };
}

export function clickerCheckpoint(player: ClickerPlayer, now: number) {
  const earned = accrued(player, now) * player.autoRate;
  return {
    coins: player.coins + earned, total: player.total + earned, taps: player.taps, power: player.power,
    auto: player.durationLevel, speed: player.speed, rank: player.rank, readyAt: player.nextAuto,
    end: player.autoEnd, rate: player.autoRate, next: player.autoEnd > now
      ? player.autoTick + (accrued(player, now) + 1) * 1000 : 0,
    revision: player.revision,
  };
}

export const rankPrices = [10000, 50000, 200000, 750000, 2500000, 8000000, 25000000, 75000000, 200000000];
const batchLimit = 40;

export function clickerDuration(player: ClickerPlayer) {
  return 15 + 5 * (player.durationLevel - 1);
}

export function clickerPrices(player: ClickerPlayer) {
  const upgrades = player.power - 1;
  return {
    power: player.power < 24 ? 100 + 45 * upgrades + 10 * upgrades ** 2 : null,
    durationLevel: player.durationLevel < 16 ? 900 * 2 ** (player.durationLevel - 1) : null,
    speed: player.speed < 16 ? 1500 * 2 ** (player.speed - 2) : null,
    rank: rankPrices[player.rank - 1] ?? null,
  };
}

function accrued(player: ClickerPlayer, now: number) {
  return player.autoTick ? Math.max(0, Math.floor((Math.min(now, player.autoEnd) - player.autoTick) / 1000)) : 0;
}

export function applyClickerQuery(
  players: Record<string, ClickerPlayer>, id: string, name: string, data: string, now: number,
) {
  const match = /^mc:([0-9]{1,12}):([a-z0-9]{8,20}):(tap|power|durationLevel|speed|rank|auto):([0-9]{1,2})$/.exec(data);
  const read = /^mc:read(?::([0-9]{1,9}))?$/.exec(data);
  if (!read && !match) return { error: 'invalid' };
  const player = players[id] ||= {
    name, coins: 0, total: 0, taps: 0, power: 1, durationLevel: 1, speed: 2, rank: 1,
    revision: 0, nextAuto: 0, autoEnd: 0, autoTick: 0, autoRate: 0, tapCredit: batchLimit, tapTime: now,
  };
  player.name = name;
  const seconds = accrued(player, now);
  player.coins += seconds * player.autoRate;
  player.total += seconds * player.autoRate;
  player.autoTick += seconds * 1000;

  let error = '';
  if (match) {
    const [, revision, nonce, action, count] = match;
    const operation = revision + ':' + nonce;
    if (operation !== player.lastOperation) {
      if (+revision !== player.revision) error = 'conflict';
      else if (action === 'tap') {
        const taps = +count;
        const credit = Math.min(batchLimit, player.tapCredit + Math.max(0, now - player.tapTime) * 0.008);
        if (taps < 1 || taps > credit) error = 'rate';
        else {
          player.tapCredit = credit - taps;
          player.tapTime = now;
          player.coins += taps * player.power;
          player.total += taps * player.power;
          player.taps += taps;
        }
      } else if (action === 'auto') {
        if (now < player.nextAuto) error = 'cooldown';
        else {
          player.nextAuto = now + 3600000;
          player.autoEnd = now + clickerDuration(player) * 1000;
          player.autoTick = now;
          player.autoRate = player.power * player.speed;
        }
      } else {
        const upgrade = action as keyof ReturnType<typeof clickerPrices>;
        const price = clickerPrices(player)[upgrade];
        if (price === null || player.coins < price) error = 'price';
        else {
          player.coins -= price;
          player[upgrade]++;
        }
      }
      if (!error) {
        player.revision++;
        player.lastOperation = operation;
      }
    }
  }

  const leaders = Object.entries(players).map(([key, value]) => ({
    key, name: value.name, rank: value.rank, total: value.total + accrued(value, now) * value.autoRate,
  })).sort((a, b) => b.rank - a.rank || b.total - a.total || a.key.localeCompare(b.key));
  const pages = Math.ceil(leaders.length / 5);
  const page = Math.min(Number(read?.[1] || 0), pages - 1);
  return {
    error, revision: player.revision, coins: player.coins, total: player.total, taps: player.taps,
    power: player.power, speed: player.speed, duration: clickerDuration(player), rank: player.rank,
    readyAt: player.nextAuto, prices: clickerPrices(player), now,
    place: leaders.findIndex(row => row.key === id) + 1,
    page, pages, players: leaders.length,
    leaders: leaders.slice(page * 5, page * 5 + 5).map(row => [row.name, row.rank, row.total]),
  };
}

export function applyClickerDaily(
  players: Record<string, ClickerPlayer>, id: string, name: string, data: string, now: number,
) {
  const match = /^mc:d(?:\.([0-9a-z]+(?:\.[0-9a-z]+){8}))?$/.exec(data);
  if (!match || data.length > 64) return { error: 'invalid' };
  const current = players[id];
  if (!match[1]) return { checkpoint: current ? clickerCheckpoint(current, now) : null };
  const [revision, coins, total, taps, power, durationLevel, speed, rank, readySeconds] =
    match[1].split('.').map(value => Number.parseInt(value, 36));
  const values = [revision, coins, total, taps, power, durationLevel, speed, rank, readySeconds];
  if (!values.every(Number.isSafeInteger) || coins > total || total > 1e12 || taps > total
      || power < 1 || power > 24 || durationLevel < 1 || durationLevel > 16
      || speed < 2 || speed > 16 || rank < 1 || rank > 10 || readySeconds * 1000 > now + 3601000) {
    return { error: 'invalid' };
  }
  const checkpoint = current ? clickerCheckpoint(current, now) : null;
  if (current?.lastOperation === data) return { checkpoint };
  if (revision !== (current?.revision ?? 0)) return { error: 'conflict', checkpoint };
  if (current?.dailySyncAt !== undefined && clickerDay(current.dailySyncAt) === clickerDay(now)) {
    return { error: 'daily', checkpoint };
  }
  if (checkpoint && (total < checkpoint.total || taps < checkpoint.taps || rank < checkpoint.rank
      || power < checkpoint.power || speed < checkpoint.speed || durationLevel < checkpoint.auto)) {
    return { error: 'conflict', checkpoint };
  }
  // ponytail: client checkpoints support offline play; actual taps cannot be independently verified.
  players[id] = {
    name, coins, total, taps, power, durationLevel, speed, rank, revision: revision + 1, lastOperation: data,
    nextAuto: readySeconds * 1000, autoEnd: 0, autoTick: 0, autoRate: 0,
    tapCredit: batchLimit, tapTime: now, dailySyncAt: now,
  };
  return { checkpoint: clickerCheckpoint(players[id], now) };
}
