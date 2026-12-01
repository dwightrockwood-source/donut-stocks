#!/usr/bin/env node
// Donut Stocks collector.
// Pulls DonutSMP auction-house + buy-order data from Donut API (https://donutapi.app,
// an unofficial community API; the official api.donutsmp.net was disabled by DonutSMP in Sept 2026)
// and writes static JSON snapshots into ./data so the frontend can chart price history.
//
// Usage:
//   node collector/collect.mjs            normal run (1-2 API calls + a few backfills)
//   node collector/collect.mjs --seed 40  also backfill 24h of history for up to 40 items
//
// Optional env vars (never commit them; use .env locally or GitHub repo secrets):
//   DONUTAPI_KEY   free key from donutapi.app dashboard (raises the rate limit). Not required.
//   DONUTAPI_BASE  override API base URL (default https://api.donutapi.app)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanSeries, at } from '../assets/series.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const HIST = path.join(DATA, 'history');

// tiny .env loader (local runs only)
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const API = process.env.DONUTAPI_BASE || 'https://api.donutapi.app';
const KEY = (process.env.DONUTAPI_KEY || '').trim();

const args = process.argv.slice(2);
const seedIdx = args.indexOf('--seed');
const SEED_N = seedIdx >= 0 ? parseInt(args[seedIdx + 1] || '40', 10) : 0;
const MAX_POINTS = 6000;          // per item, older points get thinned
const HOUR = 3600e3, DAY = 24 * HOUR;

// "Blue chip" items used for the DNUT index (only those that exist get used)
const INDEX_ITEMS = ['netherite_ingot','netherite_block','ancient_debris','diamond','diamond_block','elytra',
  'totem_of_undying','trident','mace','heavy_core','enchanted_golden_apple','golden_apple','shulker_box','beacon',
  'nether_star','ender_pearl','end_crystal','gold_block','gold_ingot','iron_ingot','iron_block','emerald',
  'emerald_block','obsidian','experience_bottle','wither_skeleton_skull','dragon_head','spawner','sea_lantern','respawn_anchor'];

let rate = { plan: KEY ? 'key' : 'keyless', remainingMonth: null, remainingMinute: null };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(p, { counted = true } = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const headers = { 'User-Agent': 'donut-stocks-collector/1.0 (+github)' };
    if (KEY) headers.Authorization = `Bearer ${KEY}`;
    let res;
    try { res = await fetch(API + p, { headers, signal: AbortSignal.timeout(30000) }); }
    catch (e) { console.warn(`fetch ${p} failed: ${e.message}`); await sleep(3000); continue; }
    if (counted) {
      const h = res.headers;
      if (h.get('x-ratelimit-plan')) rate.plan = h.get('x-ratelimit-plan');
      if (h.get('x-ratelimit-remaining-month')) rate.remainingMonth = +h.get('x-ratelimit-remaining-month');
      if (h.get('x-ratelimit-remaining-minute')) rate.remainingMinute = +h.get('x-ratelimit-remaining-minute');
    }
    if (res.status === 429) {
      const wait = Math.min(65, +(res.headers.get('retry-after') || 10)) * 1000;
      console.warn(`429 on ${p}, waiting ${wait / 1000}s`); await sleep(wait); continue;
    }
    if (res.status === 401) throw new Error('DONUTAPI_KEY was rejected (401). Remove it or make a new one.');
    if (!res.ok) { console.warn(`${p} -> HTTP ${res.status}`); return null; }
    return res.json();
  }
  return null;
}

const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJSON = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o)); };
const safeId = id => String(id).toLowerCase().replace(/[^a-z0-9_]/g, '');

function prettyName(id) {
  return id.split('_').map(w => w === 'of' || w === 'on' || w === 'a' ? w : w[0].toUpperCase() + w.slice(1)).join(' ');
}

const FIXED_TICKERS = { netherite_ingot: 'NETH', netherite_block: 'NETB', ancient_debris: 'DBRS', diamond: 'DIA',
  diamond_block: 'DIAB', elytra: 'ELY', totem_of_undying: 'TOTM', trident: 'TRDT', mace: 'MACE', heavy_core: 'CORE',
  enchanted_golden_apple: 'GAPL', golden_apple: 'GAP', shulker_box: 'SHLK', beacon: 'BCN', nether_star: 'STAR',
  ender_pearl: 'PERL', end_crystal: 'XTAL', gold_block: 'GLDB', gold_ingot: 'GLD', iron_ingot: 'IRN', emerald: 'EMRD',
  obsidian: 'OBS', experience_bottle: 'XPB', spawner: 'SPWN', ender_chest: 'ECHT', elytra_wing: 'ELYW' };
function makeTickers(ids) {
  const used = new Set(Object.values(FIXED_TICKERS)); const out = {};
  for (const id of ids) {
    if (FIXED_TICKERS[id]) { out[id] = FIXED_TICKERS[id]; continue; }
    const words = id.split('_').filter(w => !['of', 'on', 'a', 'the'].includes(w));
    let base;
    if (words.length === 1) { const w = words[0]; base = (w[0] + w.slice(1).replace(/[aeiou]/g, '')).slice(0, 4); if (base.length < 3) base = w.slice(0, 4); }
    else { const cmp = w => w[0] + w.slice(1).replace(/[aeiou]/g, ''); base = (cmp(words[0]).slice(0, 3) + cmp(words[words.length - 1]).slice(0, 2)).slice(0, 5); }
    base = base.toUpperCase(); let t = base, n = 2;
    while (used.has(t)) t = base.slice(0, 4) + n++;
    used.add(t); out[id] = t;
  }
  return out;
}

function thin(points) {
  if (points.length <= MAX_POINTS) return points;
  // keep everything from the last 14 days, thin older ones to 1 point / 2h
  const cut = Date.now() - 14 * DAY; const old = [], recent = [];
  for (const p of points) (p[0] < cut ? old : recent).push(p);
  const kept = []; let lastBucket = -1;
  for (const p of old) { const b = Math.floor(p[0] / (2 * HOUR)); if (b !== lastBucket) { kept.push(p); lastBucket = b; } else kept[kept.length - 1] = p; }
  return kept.concat(recent).slice(-MAX_POINTS);
}

function loadHistory(id) { return readJSON(path.join(HIST, `${safeId(id)}.json`), { item: id, points: [] }); }
function mergePoints(h, pts) {
  const map = new Map(h.points.map(p => [p[0], p]));
  for (const p of pts) if (Number.isFinite(p[1]) && p[1] > 0) map.set(p[0], p);
  h.points = thin([...map.values()].sort((a, b) => a[0] - b[0]));
}

function priceAtUnused(points, t) { // last price at or before t
  let lo = 0, hi = points.length - 1, ans = null;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (points[m][0] <= t) { ans = points[m]; lo = m + 1; } else hi = m - 1; }
  return ans;
}

function stats(points, now) {
  if (!points.length) return {};
  const ser = cleanSeries(points); const last = ser[ser.length - 1];
  const warm = ser.filter(p => !p.warm); const p24 = at(warm, now - DAY) || (warm[0] && warm[0].t < now - 2 * HOUR ? warm[0] : null);
  const p7 = at(warm, now - 7 * DAY);
  const win = ser.filter(p => p.t >= now - DAY && !p.outlier).map(p => p.raw);
  const sparkSrc = ser.filter(p => p.t >= now - 2 * DAY);
  const step = Math.max(1, Math.ceil(sparkSrc.length / 40));
  const spark = sparkSrc.filter((_, i) => i % step === 0 || i === sparkSrc.length - 1).map(p => +p.price.toPrecision(5));
  return {
    marketPrice: last.price,
    change24h: p24 ? (last.price - p24.price) / p24.price * 100 : null,
    changeBasis: p24 ? (p24.t <= now - DAY ? '24h' : 'since first point') : null,
    change7d: p7 ? (last.price - p7.price) / p7.price * 100 : null,
    high24h: win.length ? Math.max(...win) : null,
    low24h: win.length ? Math.min(...win) : null,
    points: points.length, firstSeen: points[0][0], spark,
  };
}

function buildIndex(histories, now, searched) {
  // chain-linked equal-weight index over blue chips, hourly, last 30 days, base 1000
  const members = INDEX_ITEMS.filter(id => histories[id] && histories[id].points.length >= 4 && searched.has(id));
  const sers = Object.fromEntries(members.map(id => [id, cleanSeries(histories[id].points).filter(p => !p.warm)]));
  if (members.length < 3) return { members, points: [] };
  const start = Math.max(now - 30 * DAY, Math.min(...members.map(id => histories[id].points[2][0])));
  const t0 = Math.ceil(start / HOUR) * HOUR; const pts = []; let val = 1000, prev = null;
  for (let t = t0; t <= now; t += HOUR) {
    const cur = {}; for (const id of members) { const p = at(sers[id], t); if (p) cur[id] = p.price; }
    if (prev) {
      const rets = []; for (const id in cur) if (prev[id]) rets.push(Math.max(-0.4, Math.min(0.4, Math.log(cur[id] / prev[id]))));
      if (rets.length) val *= Math.exp(rets.reduce((a, b) => a + b, 0) / rets.length);
    }
    if (Object.keys(cur).length >= 3) pts.push([t, +val.toFixed(2)]);
    prev = cur;
  }
  return { members, points: pts };
}

async function backfill(ids, label) {
  let done = 0;
  for (const id of ids) {
    if (rate.remainingMonth !== null && rate.remainingMonth < 300) { console.warn('monthly quota low, stopping backfill'); break; }
    const r = await get(`/v1/history?item=${encodeURIComponent(id)}&type=ah&hours=24`);
    if (r && Array.isArray(r.points)) {
      const h = loadHistory(id);
      mergePoints(h, r.points.map(p => [p.at, p.price, p.listings ?? null, null, null]));
      h.backfilled = Date.now(); writeJSON(path.join(HIST, `${safeId(id)}.json`), h); done++;
    }
    await sleep(KEY ? 1500 : 6500); // stay under 10 calls/min keyless
  }
  console.log(`${label}: backfilled ${done}/${ids.length} items`);
}

async function main() {
  const now = Date.now();
  fs.mkdirSync(HIST, { recursive: true });
  const meta = readJSON(path.join(DATA, 'meta.json'), {});
  const status = await get('/v1/status', { counted: false });

  const ah = await get('/v1/ah/items');
  if (!ah || !Array.isArray(ah.items)) { console.error('Could not read /v1/ah/items; keeping previous data.'); process.exit(1); }

  // buy orders change slowly: refresh at most every 3h
  let orders = readJSON(path.join(DATA, 'orders.json'), null);
  if (!orders || now - (orders.fetchedAt || 0) > 3 * HOUR - 5 * 60e3) {
    const o = await get('/v1/orders?limit=500');
    if (o && Array.isArray(o.orders)) { orders = { fetchedAt: now, snapshot: o.snapshot, orders: o.orders }; writeJSON(path.join(DATA, 'orders.json'), orders); }
  }
  // richest players (in-game money leaderboard), refresh at most every 3h
  let rich = readJSON(path.join(DATA, 'richest.json'), null);
  if (!rich || now - (rich.fetchedAt || 0) > 3 * HOUR - 5 * 60e3) {
    const lb = await get('/v1/leaderboard/money?limit=200');
    if (lb && Array.isArray(lb.players) && lb.players.length) {
      const atNew = lb.snapshot?.at || now;
      const prevMap = new Map();
      // compare with the previous *different* snapshot so the arrows mean something
      const base = rich && rich.snapshotAt !== atNew ? rich : (rich?.prev || null);
      for (const p of base?.players || []) prevMap.set(p.player, p);
      const players = lb.players.map(p => ({ rank: p.rank, player: p.player, money: p.money,
        prevRank: prevMap.get(p.player)?.rank ?? null, prevMoney: prevMap.get(p.player)?.money ?? null }));
      const prev = base ? { snapshotAt: base.snapshotAt, players: base.players.map(p => ({ rank: p.rank, player: p.player, money: p.money })) } : null;
      rich = { fetchedAt: now, snapshotAt: atNew, source: 'Donut API /v1/leaderboard/money (in-game /baltop, rounded by the game)', total: players.reduce((a, p) => a + p.money, 0), players, prev };
      writeJSON(path.join(DATA, 'richest.json'), rich);
      const rh = readJSON(path.join(DATA, 'richest_history.json'), { snapshots: [] });
      if (!rh.snapshots.some(x => x.at === atNew)) { rh.snapshots.push({ at: atNew, top: players.map(p => [p.player, p.money]) }); rh.snapshots = rh.snapshots.slice(-500); writeJSON(path.join(DATA, 'richest_history.json'), rh); }
    }
  }

  const bids = {};
  for (const o of orders?.orders || []) {
    const open = (o.wanted ?? 0) - (o.delivered ?? 0); if (open <= 0) continue;
    const b = bids[o.item] ||= { bid: 0, orders: 0, demand: 0, book: [] };
    b.bid = Math.max(b.bid, o.price_each); b.orders++; b.demand += open; b.book.push([o.price_each, open]);
  }

  const snapAt = ah.snapshot?.at || now;
  for (const it of ah.items) {
    const t = it.priced_at || snapAt; const h = loadHistory(it.item);
    const last = h.points[h.points.length - 1];
    if (!last || t > last[0]) {
      mergePoints(h, [[t, it.lowest_unit_price, it.listings, it.total_count, bids[it.item]?.bid || null, it.priced_at ? 1 : 0]]);
      writeJSON(path.join(HIST, `${safeId(it.item)}.json`), h);
    }
  }

  // backfill items with thin history (a few per run), or many with --seed
  const byPoints = ah.items.map(it => ({ id: it.item, n: loadHistory(it.item).points.length, b: loadHistory(it.item).backfilled, w: (it.priced_at ? 1e12 : 0) + it.listings }));
  const need = byPoints.filter(x => !x.b && x.n < 4).sort((a, b) => b.w - a.w).map(x => x.id);
  const toFill = need.slice(0, SEED_N || 3);
  if (toFill.length && (rate.remainingMonth === null || rate.remainingMonth > 800 || SEED_N)) await backfill(toFill, SEED_N ? 'seed' : 'auto');

  // rebuild outputs
  const files = fs.readdirSync(HIST).filter(f => f.endsWith('.json'));
  const histories = {}; for (const f of files) { const h = readJSON(path.join(HIST, f), null); if (h?.points?.length) histories[h.item] = h; }
  const current = new Map(ah.items.map(it => [it.item, it]));
  const ids = [...new Set([...Object.keys(histories), ...current.keys()])].sort();
  const tickers = makeTickers(ids);
  const items = [];
  for (const id of ids) {
    const h = histories[id]; const c = current.get(id); const pts = h?.points || [];
    const last = pts[pts.length - 1];
    const price = c ? c.lowest_unit_price : last?.[1];
    if (!price) continue;
    const s = stats(pts, now); const b = bids[id];
    items.push({
      id, name: prettyName(id), ticker: tickers[id], lowest: price,
      listings: c?.listings ?? last?.[2] ?? null, onSale: c?.total_count ?? last?.[3] ?? null,
      listedValue: c ? Math.round(c.lowest_unit_price * c.total_count) : null,
      bid: b?.bid || null, orders: b?.orders || 0, demand: b?.demand || 0,
      confidence: c?.priced_at ? 'searched' : 'sweep', pricedAt: c?.priced_at || snapAt, active: !!c,
      ...s, price: s.marketPrice ?? price,
    });
    if (b) writeJSON(path.join(DATA, 'book', `${safeId(id)}.json`), { item: id, snapshot: orders.snapshot, bids: b.book.sort((x, y) => y[0] - x[0]).slice(0, 25) });
  }
  // whale orders: every open buy order ranked by total value (price each x amount wanted)
  const whales = (orders?.orders || []).map(o => ({ item: o.item, name: o.name, ticker: tickers[o.item] || null, priceEach: o.price_each,
    wanted: o.wanted, delivered: o.delivered, remaining: Math.max(0, (o.wanted ?? 0) - (o.delivered ?? 0)),
    value: Math.round(o.price_each * (o.wanted ?? 0)), openValue: Math.round(o.price_each * Math.max(0, (o.wanted ?? 0) - (o.delivered ?? 0))) }))
    .filter(o => o.value > 0 && o.remaining > 0).sort((a, b) => b.value - a.value).slice(0, 150);
  writeJSON(path.join(DATA, 'whales.json'), { snapshotAt: orders?.snapshot?.at || null, fetchedAt: orders?.fetchedAt || null, count: orders?.orders?.length || 0,
    note: 'Up to 500 open buy orders per Donut API snapshot (partial: not every order on the server).', orders: whales });
  const changes = items.filter(i => i.active && i.change24h != null);
  const index = buildIndex(histories, now, new Set(ah.items.filter(i => i.priced_at).map(i => i.item)));
  writeJSON(path.join(DATA, 'index.json'), { name: 'DNUT 30', base: 1000, ...index });
  const out = {
    demo: false, generatedAt: now, source: { name: 'Donut API (unofficial, donutapi.app)', url: 'https://donutapi.app' },
    ahSnapshotAt: snapAt, ahSnapshotComplete: !!ah.snapshot?.complete, ordersSnapshotAt: orders?.snapshot?.at || null,
    server: status?.donutsmp?.[0] ? { online: status.donutsmp[0].online, players: status.donutsmp[0].players_online } : null,
    market: {
      items: items.filter(i => i.active).length,
      listedValue: items.reduce((a, i) => a + (i.listedValue || 0), 0),
      advancers: changes.filter(i => i.change24h > 0.05).length, decliners: changes.filter(i => i.change24h < -0.05).length,
      unchanged: changes.filter(i => Math.abs(i.change24h) <= 0.05).length,
      index: index.points.length ? index.points[index.points.length - 1][1] : null,
    },
    items,
  };
  writeJSON(path.join(DATA, 'latest.json'), out);
  writeJSON(path.join(DATA, 'meta.json'), { ...meta, lastRun: now, runs: (meta.runs || 0) + 1, rate });
  console.log(`ok: ${items.length} items, ${Object.keys(bids).length} with bids, index pts ${index.points.length}, quota left: ${rate.remainingMonth ?? '?'} (${rate.plan})`);
}

main().catch(e => { console.error(e.message || e); process.exit(1); });
