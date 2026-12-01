import { cleanSeries, candles, at, HOUR, DAY } from './series.js';
import { attachHover, fmtTime } from './hover.js';

const LWC = window.LightweightCharts;
const $ = (s, el = document) => el.querySelector(s);
const app = $('#app');
const LIVE_API = 'https://api.donutapi.app/v1/ah/items';
const state = { data: null, byId: new Map(), index: null, sort: { key: 'listedValue', dir: -1 }, filter: 'all', q: '', limit: 60, charts: [], lastPrices: new Map(), demo: false };

/* ---------- formatting ---------- */
const nf = new Intl.NumberFormat('en-US');
function money(v, digits = 3) {
  if (v == null || !isFinite(v)) return '—';
  const a = Math.abs(v), units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  for (const [n, u] of units) if (a >= n) return '$' + +(v / n).toPrecision(digits) + u;
  return '$' + (a >= 100 ? Math.round(v) : +v.toPrecision(digits));
}
const full = v => v == null ? '—' : '$' + (v >= 100 ? nf.format(Math.round(v)) : (+v.toFixed(2)).toString());
const num = v => v == null ? '—' : a(v);
function a(v) { return v >= 1e6 ? +(v / 1e6).toPrecision(3) + 'M' : v >= 1e4 ? +(v / 1e3).toPrecision(3) + 'K' : nf.format(v); }
const cls = v => v == null ? 'flat' : v > 0.05 ? 'up' : v < -0.05 ? 'down' : 'flat';
const pct = v => v == null ? '—' : (v > 0 ? '+' : '') + (Math.abs(v) >= 1000 ? Math.round(v) : v.toFixed(2)) + '%';
const arrow = v => v == null ? '' : v > 0.05 ? '▲' : v < -0.05 ? '▼' : '•';
function ago(t) { const s = (Date.now() - t) / 1000; if (s < 60) return 'just now'; if (s < 3600) return Math.round(s / 60) + 'm ago'; if (s < 86400) return Math.round(s / 3600) + 'h ago'; return Math.round(s / 86400) + 'd ago'; }
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const localTime = t => Math.floor(t / 1000) - new Date(t).getTimezoneOffset() * 60; // charts show browser-local time

/* ---------- icons ---------- */
const ICONS = id => [`https://mc.nerothe.com/img/1.21.4/minecraft_${id}.png`, `https://assets.mcasset.cloud/1.21.4/assets/minecraft/textures/item/${id}.png`, `https://assets.mcasset.cloud/1.21.4/assets/minecraft/textures/block/${id}.png`];
function icon(it, cls = 'ico') {
  return `<img class="${cls}" loading="lazy" alt="" data-id="${esc(it.id)}" data-i="0" data-t="${esc(it.ticker[0])}" src="${ICONS(it.id)[0]}">`;
}
document.addEventListener('error', e => {
  const img = e.target; if (img.tagName !== 'IMG' || !img.dataset.id) return;
  const i = +img.dataset.i + 1, list = ICONS(img.dataset.id);
  if (i < list.length) { img.dataset.i = i; img.src = list[i]; return; }
  const span = document.createElement('span'); span.className = img.className + ' letter'; span.textContent = img.dataset.t; img.replaceWith(span);
}, true);

/* ---------- sparkline ---------- */
function spark(vals, w = 90, h = 28, color) {
  if (!vals || vals.length < 2) return `<svg width="${w}" height="${h}"></svg>`;
  const mn = Math.min(...vals), mx = Math.max(...vals), r = mx - mn || 1;
  const pts = vals.map((v, i) => [(i / (vals.length - 1)) * w, h - 3 - ((v - mn) / r) * (h - 6)]);
  const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('');
  const c = color || (vals[vals.length - 1] >= vals[0] ? 'var(--up)' : 'var(--down)');
  const gid = 'g' + Math.random().toString(36).slice(2, 8);
  return `<svg class="sp" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c}" stop-opacity=".35"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs><path d="${d}L${w} ${h}L0 ${h}Z" fill="url(#${gid})"/><path d="${d}" fill="none" stroke="${c}" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
}

/* ---------- data ---------- */
async function getJSON(url) { const r = await fetch(url, { cache: 'no-cache' }); if (!r.ok) throw new Error(r.status); return r.json(); }

async function loadData(first) {
  let data, index;
  state.rich = await getJSON('data/richest.json').catch(() => null);
  state.whales = await getJSON('data/whales.json').catch(() => null);
  try { data = await getJSON('data/latest.json'); index = await getJSON('data/index.json').catch(() => null); }
  catch { data = makeDemo(); index = data._index; }
  if (!data.items || !data.items.length) { data = makeDemo(); index = data._index; }
  const prev = state.byId;
  state.data = data; state.index = index; state.demo = !!data.demo;
  state.byId = new Map(data.items.map(i => [i.id, i]));
  $('#demo-banner').hidden = !state.demo;
  renderChrome();
  return prev;
}

function flashChanges(prev) {
  document.querySelectorAll('[data-row]').forEach(tr => {
    const o = prev.get(tr.dataset.row), n = state.byId.get(tr.dataset.row);
    if (o && n && o.price !== n.price) { tr.classList.remove('flash-up', 'flash-down'); void tr.offsetWidth; tr.classList.add(n.price > o.price ? 'flash-up' : 'flash-down'); }
  });
}

// Live "lowest listing" ticks straight from Donut API (keyless, from the visitor's browser).
let liveFails = 0;
async function liveTick() {
  if (state.demo || document.hidden || liveFails > 3) return;
  try {
    const r = await fetch(LIVE_API); if (!r.ok) throw new Error(r.status);
    const j = await r.json(); liveFails = 0;
    for (const x of j.items || []) {
      const it = state.byId.get(x.item); if (!it) continue;
      const old = it.lowest; it.lowest = x.lowest_unit_price; it.listings = x.listings; it.onSale = x.total_count;
      if (old !== it.lowest) { const el = document.querySelector(`[data-low="${CSS.escape(x.item)}"]`); if (el) { el.textContent = money(it.lowest); el.classList.remove('flash-up', 'flash-down'); void el.offsetWidth; el.classList.add(it.lowest > old ? 'flash-up' : 'flash-down'); } }
    }
    state.liveAt = Date.now(); renderStatus();
  } catch { liveFails++; }
}

/* ---------- chrome: tape + status ---------- */
function renderChrome() {
  const top = [...state.data.items].filter(i => i.active !== false).sort((a, b) => (b.listedValue || 0) - (a.listedValue || 0)).slice(0, 40);
  const html = top.map(i => `<a href="#/item/${encodeURIComponent(i.id)}">${icon(i, '')}<span class="tk">${esc(i.ticker)}</span><span class="px">${money(i.price)}</span><span class="${cls(i.change24h)}">${arrow(i.change24h)} ${pct(i.change24h)}</span></a>`).join('');
  $('#tape').innerHTML = html + html;
  renderStatus();
}
function renderStatus() {
  const d = state.data, t = state.liveAt || d.generatedAt;
  const stale = Date.now() - d.generatedAt > 3 * HOUR;
  $('#live').classList.toggle('stale', stale || state.demo);
  $('#live span').textContent = state.demo ? 'DEMO' : stale ? 'DELAYED' : 'LIVE';
  $('#players').textContent = d.server?.players ? `● DonutSMP ${nf.format(d.server.players)} online` : '';
  $('#updated').textContent = 'upd ' + ago(t);
}

/* ---------- search ---------- */
function searchItems(q, n = 8) {
  q = q.trim().toLowerCase(); if (!q) return [];
  const sc = i => { const t = i.ticker.toLowerCase(), nm = i.name.toLowerCase(), id = i.id;
    return t === q ? 0 : t.startsWith(q) ? 1 : nm.startsWith(q) ? 2 : id.includes(q.replace(/ /g, '_')) || nm.includes(q) ? 3 : 9; };
  return state.data.items.map(i => [sc(i), i]).filter(x => x[0] < 9).sort((a, b) => a[0] - b[0] || (b[1].listedValue || 0) - (a[1].listedValue || 0)).slice(0, n).map(x => x[1]);
}
const sInput = $('#search'), sBox = $('#suggest'); let sSel = 0;
function drawSuggest() {
  const res = searchItems(sInput.value); sBox.hidden = !res.length;
  sBox.innerHTML = res.map((i, k) => `<a href="#/item/${encodeURIComponent(i.id)}" class="${k === sSel ? 'sel' : ''}">${icon(i)}<span class="tk">${esc(i.ticker)}</span><span class="nm">${esc(i.name)}</span><span class="px">${money(i.price)}</span><span class="${cls(i.change24h)} mono">${pct(i.change24h)}</span></a>`).join('');
}
sInput.addEventListener('input', () => { sSel = 0; drawSuggest(); });
sInput.addEventListener('keydown', e => {
  const n = sBox.querySelectorAll('a').length;
  if (e.key === 'ArrowDown') { sSel = (sSel + 1) % n; drawSuggest(); e.preventDefault(); }
  else if (e.key === 'ArrowUp') { sSel = (sSel - 1 + n) % n; drawSuggest(); e.preventDefault(); }
  else if (e.key === 'Enter') { const a = sBox.querySelectorAll('a')[sSel]; if (a) { location.hash = a.getAttribute('href'); closeSuggest(); } }
  else if (e.key === 'Escape') closeSuggest();
});
function closeSuggest() { sBox.hidden = true; sInput.value = ''; sInput.blur(); }
sBox.addEventListener('click', closeSuggest);
document.addEventListener('click', e => { if (!e.target.closest('.search')) sBox.hidden = true; });
document.addEventListener('keydown', e => { if (e.key === '/' && document.activeElement.tagName !== 'INPUT') { e.preventDefault(); sInput.focus(); } });

/* ---------- charts ---------- */
function baseChart(el, opts = {}) {
  const c = LWC.createChart(el, {
    autoSize: true,
    layout: { background: { type: 'solid', color: 'transparent' }, textColor: '#8a94a8', fontFamily: 'JetBrains Mono, monospace', fontSize: 11 },
    grid: { vertLines: { color: 'rgba(34,42,58,.5)' }, horzLines: { color: 'rgba(34,42,58,.5)' } },
    rightPriceScale: { borderColor: '#222a3a' },
    timeScale: { borderColor: '#222a3a', timeVisible: true, secondsVisible: false, rightOffset: 4 },
    crosshair: { mode: 0, vertLine: { visible: false, labelVisible: false }, horzLine: { visible: false, labelVisible: false } },
    handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
    localization: { priceFormatter: p => money(p, 4) },
    ...opts,
  });
  state.charts.push(c); return c;
}
function killCharts() { state.charts.forEach(c => { try { c.remove(); } catch {} }); state.charts = []; }

/* ---------- dashboard ---------- */
function renderHome() {
  const d = state.data, m = d.market, items = d.items.filter(i => i.active !== false);
  const idx = state.index?.points || [];
  const idxLast = idx.length ? idx[idx.length - 1][1] : null;
  const idx24 = idx.length ? (at(idx.map(p => ({ t: p[0], v: p[1] })), Date.now() - DAY) || { v: idx[0][1] }).v : null;
  const idxChg = idxLast && idx24 ? (idxLast - idx24) / idx24 * 100 : null;
  const tot = (m.advancers + m.decliners + m.unchanged) || 1;
  const exact = items.filter(i => i.confidence === 'searched').length;
  app.innerHTML = `
  <section class="grid stats">
    <div class="card stat"><h3>DNUT 30 Index</h3><div class="v mono">${idxLast ? idxLast.toFixed(2) : '—'}</div><div class="s ${cls(idxChg)}">${arrow(idxChg)} ${pct(idxChg)} <span class="dim">24h</span></div>${spark(idx.slice(-48).map(p => p[1]), 96, 34)}</div>
    <div class="card stat"><h3>Listed Market Value</h3><div class="v mono">${money(m.listedValue)}</div><div class="s muted">value of everything on /ah</div></div>
    <div class="card stat"><h3>Market Breadth</h3><div class="v mono"><span class="up">${m.advancers}</span><span class="dim"> / </span><span class="down">${m.decliners}</span></div><div class="breadth"><i style="width:${m.advancers / tot * 100}%;background:var(--up)"></i><i style="width:${m.unchanged / tot * 100}%;background:var(--dim)"></i><i style="width:${m.decliners / tot * 100}%;background:var(--down)"></i></div></div>
    <div class="card stat"><h3>Items Tracked</h3><div class="v mono">${nf.format(m.items)}</div><div class="s muted">${exact} exact · ${m.items - exact} estimated</div></div>
    <div class="card stat"><h3>Server</h3><div class="v mono">${d.server?.players ? nf.format(d.server.players) : '—'}</div><div class="s muted">players online · snapshot ${ago(d.ahSnapshotAt)}</div></div>
  </section>
  <section class="grid row2">
    <div class="card"><div class="chart-head"><div><h3>DNUT 30 · Blue-chip index</h3><div class="big">${idxLast ? idxLast.toFixed(2) : '—'} <span class="${cls(idxChg)}" style="font-size:16px">${arrow(idxChg)} ${pct(idxChg)}</span></div></div>
      <div class="seg" id="idxRange"><button data-r="6">6H</button><button data-r="24" class="on">24H</button><button data-r="168">7D</button><button data-r="0">ALL</button></div></div>
      <div id="idxChart" class="chart"></div>
      <div class="note">Equal-weight, chain-linked index of up to 30 big items (netherite, elytra, totems, maces…). Base 1000 at first snapshot. Members: ${(state.index?.members || []).length}.</div></div>
    <div class="card"><h3>Market Heatmap <span class="chip">24h</span></h3><div class="heat" id="heat"></div></div>
  </section>
  <section class="grid row3">
    <div class="card"><h3><span class="up">▲</span> Top Gainers</h3><div id="gain"></div></div>
    <div class="card"><h3><span class="down">▼</span> Top Losers</h3><div id="lose"></div></div>
    <div class="card"><h3>🔥 Most Listed</h3><div id="vol"></div></div>
  </section>
  <section class="grid row2b">
    <div class="card"><h3>👑 Richest Players <a class="chip" href="#/richest" style="margin-left:auto">View all →</a></h3><div id="holders"></div></div>
    <div class="card"><h3>🐋 Largest Buy Orders <a class="chip" href="#/orders" style="margin-left:auto">View all →</a></h3><div id="whalesMini"></div></div>
  </section>
  <section class="card" style="margin-top:16px">
    <h3>All Items</h3>
    <div class="tbl-tools" id="filters">
      ${[['all', 'All'], ['gain', 'Gainers'], ['lose', 'Losers'], ['exact', 'Exact prices'], ['bids', 'Has buy orders']].map(([k, l]) => `<button class="filter ${state.filter === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}
      <input id="tq" placeholder="Filter table…" value="${esc(state.q)}">
    </div>
    <div class="tblwrap"><table><thead><tr>
      <th class="l">#</th><th class="l" data-k="name">Item</th><th data-k="price">Price</th><th data-k="change24h">24h</th><th data-k="change7d" class="hide-sm">7d</th>
      <th data-k="lowest" class="hide-sm">Lowest now</th><th data-k="bid" class="hide-sm">Best bid</th><th data-k="listings" class="hide-sm">Listings</th><th data-k="listedValue">Mkt value</th><th class="hide-sm">48h</th><th class="hide-sm l">Data</th>
    </tr></thead><tbody id="tbody"></tbody></table></div>
    <button class="more" id="more">Show more</button>
  </section>`;

  // movers
  const pick = arr => { const ex = arr.filter(i => i.confidence === 'searched'); return ex.length >= 7 ? ex : ex.concat(arr.filter(i => i.confidence !== 'searched')); };
  const ch = items.filter(i => i.change24h != null && i.points >= 6);
  const row = i => `<a class="mv" href="#/item/${encodeURIComponent(i.id)}">${icon(i)}<span class="tk">${esc(i.ticker)}</span><span class="nm">${esc(i.name)}${i.confidence === 'searched' ? '' : ' <span class="est">EST</span>'}</span><span class="px">${money(i.price)}</span><span class="pct ${cls(i.change24h)}">${pct(i.change24h)}</span></a>`;
  $('#gain').innerHTML = pick(ch.filter(i => i.change24h > 0).sort((a, b) => b.change24h - a.change24h)).slice(0, 7).map(row).join('') || '<div class="empty">No gainers yet</div>';
  $('#lose').innerHTML = pick(ch.filter(i => i.change24h < 0).sort((a, b) => a.change24h - b.change24h)).slice(0, 7).map(row).join('') || '<div class="empty">No losers yet</div>';
  $('#vol').innerHTML = [...items].sort((a, b) => (b.onSale || 0) - (a.onSale || 0)).slice(0, 7).map(i => `<a class="mv" href="#/item/${encodeURIComponent(i.id)}">${icon(i)}<span class="tk">${esc(i.ticker)}</span><span class="nm">${esc(i.name)}</span><span class="px">${num(i.onSale)} <span class="dim">on sale</span></span></a>`).join('');

  $('#holders').innerHTML = holdersHTML(10);
  $('#whalesMini').innerHTML = whalesMiniHTML(10);

  // heatmap
  const hm = [...items].filter(i => i.listedValue && i.change24h != null).sort((a, b) => b.listedValue - a.listedValue).slice(0, 26);
  $('#heat').innerHTML = hm.map((i, k) => {
    const c = i.change24h ?? 0, s = Math.min(1, Math.abs(c) / 8);
    const bg = c > 0.05 ? `rgba(22,199,132,${0.18 + s * 0.6})` : c < -0.05 ? `rgba(234,57,67,${0.18 + s * 0.6})` : 'rgba(93,102,121,.35)';
    return `<a href="#/item/${encodeURIComponent(i.id)}" class="${k < 2 ? 'l' : k < 6 ? 'm' : ''}" style="background:${bg}" title="${esc(i.name)} · ${money(i.price)} · ${pct(i.change24h)}">${icon(i, '')}<span class="tk">${esc(i.ticker)}</span><span class="p">${pct(i.change24h)}</span></a>`;
  }).join('');

  // index chart
  if (idx.length > 1) {
    const c = baseChart($('#idxChart'), { localization: { priceFormatter: p => p.toFixed(2) } });
    const up = idxChg == null || idxChg >= 0;
    const col = up ? 'rgb(22,199,132)' : 'rgb(234,57,67)';
    const s = c.addAreaSeries({ lineColor: col, topColor: up ? 'rgba(22,199,132,.32)' : 'rgba(234,57,67,.32)', bottomColor: 'rgba(0,0,0,0)', lineWidth: 2.5, lineType: 0, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false });
    const all = idx.map(p => ({ time: localTime(p[0]), value: p[1] }));
    let shown = all;
    const setR = h => { shown = h ? all.filter(p => p.time >= localTime(Date.now() - h * HOUR)) : all; if (shown.length < 2) shown = all.slice(-2); s.setData(shown); s.applyOptions({ pointMarkersVisible: shown.length <= 30 }); c.timeScale().fitContent(); };
    setR(24);
    attachHover(c, $('#idxChart'), { series: () => s, data: () => shown, color: () => col, format: v => v.toFixed(2),
      tooltip: (pt, v, t) => { const base = shown[0].value, ch = (v - base) / base * 100; return `<div class="tp">${v.toFixed(2)}</div><div class="${cls(ch)}">${pct(ch)} <span class="dim">vs range start</span></div><div class="tt">${fmtTime(t)}</div>`; } });
    $('#idxRange').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $('#idxRange .on')?.classList.remove('on'); b.classList.add('on'); setR(+b.dataset.r); });
  } else $('#idxChart').innerHTML = '<div class="empty">The index chart fills in after a few collector runs.</div>';

  // table
  $('#filters').addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (!b) return; state.filter = b.dataset.f; state.limit = 60; document.querySelectorAll('#filters .filter').forEach(x => x.classList.toggle('on', x === b)); drawTable(); });
  $('#tq').addEventListener('input', e => { state.q = e.target.value; state.limit = 60; drawTable(); });
  document.querySelector('thead').addEventListener('click', e => { const th = e.target.closest('th[data-k]'); if (!th) return; const k = th.dataset.k; state.sort = { key: k, dir: state.sort.key === k ? -state.sort.dir : (k === 'name' ? 1 : -1) }; drawTable(); });
  $('#more').addEventListener('click', () => { state.limit += 80; drawTable(); });
  drawTable();
}

function drawTable() {
  let rows = state.data.items.filter(i => i.active !== false);
  const f = state.filter;
  if (f === 'gain') rows = rows.filter(i => i.change24h > 0.05); else if (f === 'lose') rows = rows.filter(i => i.change24h < -0.05);
  else if (f === 'exact') rows = rows.filter(i => i.confidence === 'searched'); else if (f === 'bids') rows = rows.filter(i => i.bid);
  if (state.q.trim()) { const q = state.q.trim().toLowerCase(); rows = rows.filter(i => i.name.toLowerCase().includes(q) || i.ticker.toLowerCase().includes(q)); }
  const { key, dir } = state.sort;
  rows.sort((a, b) => { const x = a[key], y = b[key]; if (x == null) return 1; if (y == null) return -1; return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir; });
  document.querySelectorAll('th[data-k]').forEach(th => { th.classList.toggle('sorted', th.dataset.k === key); th.textContent = th.textContent.replace(/ [▲▼]$/, '') + (th.dataset.k === key ? (dir > 0 ? ' ▲' : ' ▼') : ''); });
  $('#tbody').innerHTML = rows.slice(0, state.limit).map((i, k) => `<tr data-row="${esc(i.id)}" onclick="location.hash='#/item/${encodeURIComponent(i.id)}'">
    <td class="l rank">${k + 1}</td>
    <td class="l item">${icon(i)}<span class="tk">${esc(i.ticker)}</span><span class="nm">${esc(i.name)}</span></td>
    <td>${money(i.price)}</td>
    <td class="${cls(i.change24h)}">${arrow(i.change24h)} ${pct(i.change24h)}</td>
    <td class="hide-sm ${cls(i.change7d)}">${pct(i.change7d)}</td>
    <td class="hide-sm" data-low="${esc(i.id)}">${money(i.lowest)}</td>
    <td class="hide-sm">${money(i.bid)}</td>
    <td class="hide-sm">${num(i.listings)}</td>
    <td>${money(i.listedValue)}</td>
    <td class="hide-sm">${spark(i.spark)}</td>
    <td class="hide-sm l">${i.confidence === 'searched' ? '<span class="chip exact">Exact</span>' : '<span class="chip est">Est.</span>'}</td></tr>`).join('') || '<tr><td colspan="11" class="empty">No items match.</td></tr>';
  $('#more').style.display = rows.length > state.limit ? '' : 'none';
}


/* ---------- richest players + whale orders ---------- */
const STEVE = 'https://mc-heads.net/avatar/MHF_Steve/64';
const head = (name, cls = 'head') => `<img class="${cls}" loading="lazy" alt="" src="https://mc-heads.net/avatar/${encodeURIComponent(name)}/64" onerror="this.onerror=null;this.src='${STEVE}'">`;
function rankChange(p) {
  if (!state.rich?.prev) return '<span class="rkchg dim">—</span>';
  if (p.prevRank == null) return '<span class="rkchg" style="color:#7fd6ff">NEW</span>';
  const d = p.prevRank - p.rank;
  return d > 0 ? `<span class="rkchg up">▲${d}</span>` : d < 0 ? `<span class="rkchg down">▼${-d}</span>` : '<span class="rkchg dim">=</span>';
}
function holdersHTML(n) {
  const r = state.rich; if (!r?.players?.length) return '<div class="empty">No leaderboard data yet.</div>';
  const top = r.players[0].money;
  return r.players.slice(0, n).map(p => `<div class="hold"><span class="rk ${p.rank <= 3 ? 'g' + p.rank : ''}">${p.rank}</span>${head(p.player)}<span class="pn">${esc(p.player)}</span><span class="bar"><i style="width:${(p.money / top * 100).toFixed(1)}%"></i></span><span class="mn">${money(p.money)}</span>${rankChange(p)}</div>`).join('')
    + `<div class="note">In-game money leaderboard · snapshot ${ago(r.snapshotAt)} · amounts rounded by the game.</div>`;
}
function whaleItem(o) { return state.byId.get(o.item) || { id: o.item, ticker: o.ticker || o.item.slice(0, 4).toUpperCase(), name: o.name }; }
function whalesMiniHTML(n) {
  const w = state.whales; if (!w?.orders?.length) return '<div class="empty">No buy-order data yet.</div>';
  return w.orders.slice(0, n).map((o, k) => { const it = whaleItem(o); const fill = o.wanted ? o.delivered / o.wanted * 100 : 0;
    return `<a class="mv whale" href="#/item/${encodeURIComponent(o.item)}"><span class="rk dim mono" style="width:20px;text-align:right">${k + 1}</span>${icon(it)}<span class="tk">${esc(it.ticker)}</span><span class="nm">${num(o.wanted)} × ${money(o.priceEach)}</span><span class="prog" title="${fill.toFixed(0)}% filled"><i style="width:${fill}%"></i></span><span class="px" style="min-width:70px;text-align:right"><b>${money(o.value)}</b></span></a>`; }).join('')
    + `<div class="note">Total value = price each × amount wanted. Orders snapshot ${w.snapshotAt ? ago(w.snapshotAt) : '—'} (${w.count} orders seen, not every order on the server).</div>`;
}
function renderRichest() {
  const r = state.rich;
  if (!r?.players?.length) { app.innerHTML = '<div class="card empty">No leaderboard data yet. It refreshes with the hourly collector.</div>'; return; }
  const P = r.players, medals = ['🥇', '🥈', '🥉'], top = P[0].money;
  const pod = [1, 0, 2].filter(i => P[i]).map(i => `<div class="pod p${i + 1}" style="animation-delay:${i * 80}ms"><div class="medal">${medals[i]}</div>${head(P[i].player, '')}<div class="nm">${esc(P[i].player)}</div><div class="mn">${money(P[i].money)}</div><div class="dim mono" style="font-size:11px;margin-top:2px">${full(P[i].money)}</div></div>`).join('');
  app.innerHTML = `<div class="crumbs"><a href="#/">Markets</a> / Richest players</div>
  <div class="ihead"><div><h1>👑 Richest Players</h1><div class="sub"><span class="chip">Top ${P.length}</span><span class="chip">Combined ${money(r.total)}</span><span class="chip">snapshot ${ago(r.snapshotAt)}</span></div></div></div>
  <div class="podium">${pod}</div>
  <section class="card"><h3>Top holders</h3><div class="tblwrap"><table><thead><tr><th class="l">#</th><th class="l">Player</th><th>Balance</th><th class="hide-sm">Share of top ${P.length}</th><th class="hide-sm">vs #1</th><th>Rank Δ</th></tr></thead><tbody>
  ${P.map(p => `<tr style="cursor:default"><td class="l rank">${p.rank}</td><td class="l item">${head(p.player)}<span style="font-weight:600;color:var(--text)">${esc(p.player)}</span></td><td><b>${money(p.money)}</b></td><td class="hide-sm">${(p.money / r.total * 100).toFixed(2)}%</td><td class="hide-sm"><div class="hold" style="padding:0;justify-content:flex-end"><span class="bar" style="max-width:160px"><i style="width:${(p.money / top * 100).toFixed(1)}%"></i></span></div></td><td>${rankChange(p)}</td></tr>`).join('')}
  </tbody></table></div><div class="note">Source: DonutSMP's in-game money leaderboard, read by Donut API (unofficial). Amounts are rounded by the game to 2–3 significant digits. Rank changes compare with the previous leaderboard snapshot.</div></section>`;
}
function renderOrders() {
  const w = state.whales;
  if (!w?.orders?.length) { app.innerHTML = '<div class="card empty">No buy-order data yet.</div>'; return; }
  const totalOpen = w.orders.reduce((a, o) => a + o.openValue, 0);
  app.innerHTML = `<div class="crumbs"><a href="#/">Markets</a> / Whale orders</div>
  <div class="ihead"><div><h1>🐋 Largest Buy Orders</h1><div class="sub"><span class="chip">${w.orders.length} biggest of ${w.count} seen</span><span class="chip">Still to fill ${money(totalOpen)}</span><span class="chip">snapshot ${w.snapshotAt ? ago(w.snapshotAt) : '—'}</span></div></div></div>
  <section class="card"><div class="tblwrap"><table><thead><tr><th class="l">#</th><th class="l">Item</th><th>Price each</th><th>Wanted</th><th class="hide-sm">Delivered</th><th class="hide-sm">Filled</th><th class="hide-sm">Still to fill</th><th>Total value</th></tr></thead><tbody>
  ${w.orders.map((o, k) => { const it = whaleItem(o), fill = o.wanted ? o.delivered / o.wanted * 100 : 0;
    return `<tr onclick="location.hash='#/item/${encodeURIComponent(o.item)}'"><td class="l rank">${k + 1}</td><td class="l item">${icon(it)}<span class="tk">${esc(it.ticker)}</span><span class="nm">${esc(o.name || it.name)}</span></td><td>${full(o.priceEach)}</td><td>${num(o.wanted)}</td><td class="hide-sm">${num(o.delivered)}</td><td class="hide-sm whale"><div class="ofill"><span class="prog"><i style="width:${fill}%"></i></span>${fill.toFixed(0)}%</div></td><td class="hide-sm">${money(o.openValue)}</td><td><b>${money(o.value)}</b></td></tr>`; }).join('')}
  </tbody></table></div><div class="note">Ranked by total value = price each × amount wanted. Source: Donut API buy-order snapshot (up to 500 open orders per snapshot, so it's a partial view of the server).</div></section>`;
}

/* ---------- item page ---------- */
async function renderItem(id) {
  const it = state.byId.get(id);
  if (!it) { app.innerHTML = `<div class="crumbs"><a href="#/">Markets</a> / ${esc(id)}</div><div class="card empty">No data for “${esc(id)}” yet.</div>`; return; }
  app.innerHTML = `
  <div class="crumbs"><a href="#/">Markets</a> / <span>${esc(it.ticker)}</span></div>
  <div class="ihead">${icon(it)}
    <div><h1>${esc(it.name)}</h1><div class="sub"><span class="chip">${esc(it.ticker)}</span><span class="chip">minecraft:${esc(it.id)}</span>${it.confidence === 'searched' ? '<span class="chip exact">Exact price</span>' : '<span class="chip est">Estimated price</span>'}</div></div>
    <div class="pricebox"><div class="price mono" id="bigPrice">${full(it.price)}</div><div class="delta ${cls(it.change24h)}">${arrow(it.change24h)} ${pct(it.change24h)} <span class="dim">${it.changeBasis === '24h' ? '24h' : it.changeBasis || ''}</span></div></div>
  </div>
  <section class="grid row2" style="margin-top:0">
    <div class="card">
      <div class="chart-head"><div class="legend" id="legend"></div>
        <div class="seg" id="ctype"><button data-t="candle" class="on">Candles</button><button data-t="line">Line</button></div>
        <div class="seg" id="cint" style="margin-left:6px"><button data-i="15">15m</button><button data-i="60" class="on">1H</button><button data-i="240">4H</button><button data-i="1440">1D</button></div></div>
      <div id="ichart" class="chart tall"><div class="loading"><div class="spinner"></div></div></div>
      <div class="note">Candles use every auction-house snapshot (outliers removed). Line = market price (lower quartile of the last 12h of snapshots). Bars = listings seen.</div>
    </div>
    <div class="grid" style="align-content:start">
      <div class="card"><h3>Key stats</h3><div class="kv">
        <div><span>Market price</span><span>${full(it.price)}</span></div><div><span>Lowest listing</span><span data-low="${esc(it.id)}">${money(it.lowest)}</span></div>
        <div><span>24h high</span><span>${money(it.high24h)}</span></div><div><span>24h low</span><span>${money(it.low24h)}</span></div>
        <div><span>7d change</span><span class="${cls(it.change7d)}">${pct(it.change7d)}</span></div><div><span>Best bid</span><span>${money(it.bid)}</span></div>
        <div><span>Spread</span><span>${it.bid && it.lowest ? pct((it.lowest - it.bid) / it.lowest * 100) : '—'}</span></div><div><span>Listings</span><span>${num(it.listings)}</span></div>
        <div><span>On sale</span><span>${num(it.onSale)}</span></div><div><span>Mkt value</span><span>${money(it.listedValue)}</span></div>
        <div><span>Buy orders</span><span>${it.orders || 0}</span></div><div><span>Demand</span><span>${num(it.demand)}</span></div>
        <div><span>Tracked since</span><span>${it.firstSeen ? new Date(it.firstSeen).toLocaleDateString() : '—'}</span></div><div><span>Snapshots</span><span>${num(it.points)}</span></div>
      </div></div>
      <div class="card book"><h3>Buy orders <span class="chip">bids</span></h3><div id="book"><div class="empty">Loading…</div></div></div>
    </div>
  </section>
  <section class="card" style="margin-top:16px"><h3>Similar items</h3><div id="similar" class="grid row3" style="margin-top:0"></div></section>`;

  // similar
  const words = it.id.split('_');
  const sim = state.data.items.filter(x => x.id !== it.id && x.active !== false && x.id.split('_').some(w => w.length > 3 && words.includes(w))).sort((a, b) => (b.listedValue || 0) - (a.listedValue || 0)).slice(0, 6);
  $('#similar').innerHTML = sim.map(i => `<a class="mv" href="#/item/${encodeURIComponent(i.id)}">${icon(i)}<span class="tk">${esc(i.ticker)}</span><span class="nm">${esc(i.name)}</span><span class="px">${money(i.price)}</span><span class="pct ${cls(i.change24h)}">${pct(i.change24h)}</span></a>`).join('') || '<div class="empty">Nothing similar.</div>';

  // book
  (state.demo ? Promise.resolve(it._book ? { bids: it._book } : null) : getJSON(`data/book/${encodeURIComponent(id)}.json`)).then(b => {
    if (!b?.bids?.length) throw 0;
    const mx = Math.max(...b.bids.map(x => x[1]));
    $('#book').innerHTML = `<div class="lvl hdr"><span>Price each</span><span>Wanted</span></div>` + b.bids.slice(0, 12).map(([p, q]) => `<div class="lvl"><i style="width:${q / mx * 100}%"></i><span class="up">${full(p)}</span><span>${num(q)}</span></div>`).join('') + (b.snapshot?.at ? `<div class="note">Orders snapshot ${ago(b.snapshot.at)}.</div>` : '');
  }).catch(() => { $('#book').innerHTML = '<div class="empty">No open buy orders seen.</div>'; });

  // history + chart
  let pts;
  try { pts = state.demo ? it._hist : (await getJSON(`data/history/${encodeURIComponent(id)}.json`)).points; } catch { pts = []; }
  if (location.hash !== `#/item/${encodeURIComponent(id)}` && location.hash !== `#/item/${id}`) return;
  const ser = cleanSeries(pts || []);
  const el = $('#ichart'); el.innerHTML = '';
  if (ser.length < 2) { el.innerHTML = '<div class="empty">Not enough history yet. It builds up every time the collector runs.</div>'; return; }
  if (ser.length < 12) el.insertAdjacentHTML('beforeend', `<div class="fewpts">${ser.length} snapshots so far · more every hour</div>`);
  const c = baseChart(el);
  const candle = c.addCandlestickSeries({ upColor: '#16c784', downColor: '#ea3943', borderVisible: false, wickUpColor: '#16c784', wickDownColor: '#ea3943', priceLineVisible: false });
  const line = c.addAreaSeries({ lineColor: 'rgb(58,155,255)', topColor: 'rgba(58,155,255,.30)', bottomColor: 'rgba(58,155,255,0)', lineWidth: 2.5, lineType: 0, visible: false, crosshairMarkerVisible: false, priceLineVisible: false });
  const ma = c.addLineSeries({ color: 'rgba(124,92,255,.9)', lineWidth: 1.5, lineType: 0, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  const vol = c.addHistogramSeries({ priceScaleId: 'vol', priceFormat: { type: 'volume' }, color: 'rgba(124,92,255,.25)', lastValueVisible: false, priceLineVisible: false });
  c.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
  c.priceScale('right').applyOptions({ scaleMargins: { top: 0.1, bottom: 0.22 } });
  const lineData = ser.map(p => ({ time: localTime(p.t), value: p.price })).filter((p, i, a) => !i || p.time > a[i - 1].time);
  line.setData(lineData);
  line.applyOptions({ pointMarkersVisible: lineData.length <= 30 });
  let type = 'candle', interval = 60, cd = [], closes = [];
  const draw = () => {
    cd = candles(ser, interval * 60e3).map(k => ({ ...k, time: localTime(k.time * 1000) }));
    closes = cd.map(k => ({ ...k, value: k.close }));
    candle.setData(cd);
    vol.setData(cd.map(k => ({ time: k.time, value: k.volume, color: k.close >= k.open ? 'rgba(22,199,132,.28)' : 'rgba(234,57,67,.28)' })));
    ma.setData(cd.map((k, i) => { const w = cd.slice(Math.max(0, i - 6), i + 1); return { time: k.time, value: w.reduce((s, x) => s + x.close, 0) / w.length }; }));
    candle.applyOptions({ visible: type === 'candle' }); ma.applyOptions({ visible: type === 'candle' && cd.length > 3 }); line.applyOptions({ visible: type === 'line' }); vol.applyOptions({ visible: type === 'candle' });
    c.timeScale().fitContent(); legend(null);
  };
  const legend = pt => {
    if (!$('#legend')) return;
    if (type === 'line') { const v = pt ? pt.v : lineData[lineData.length - 1].value; $('#legend').innerHTML = `<span>Market <b>${full(v)}</b></span>`; return; }
    const k = pt?.pt || cd[cd.length - 1]; if (!k) return; const ch = (k.close - k.open) / k.open * 100;
    $('#legend').innerHTML = `<span>O <b>${money(k.open, 4)}</b></span><span>H <b>${money(k.high, 4)}</b></span><span>L <b>${money(k.low, 4)}</b></span><span>C <b>${money(k.close, 4)}</b></span><span class="${cls(ch)}">${pct(ch)}</span>${cd.length > 3 ? '<span style="color:#7c5cff">MA7</span>' : ''}`;
  };
  const first = () => (type === 'line' ? lineData[0].value : cd[0]?.close);
  attachHover(c, el, {
    series: () => type === 'line' ? line : candle,
    data: () => type === 'line' ? lineData : closes,
    color: () => type === 'line' ? 'rgb(58,155,255)' : 'rgb(124,92,255)',
    format: v => money(v, 4),
    tooltip: (pt, v, t) => {
      const ch = (v - first()) / first() * 100;
      if (type === 'line') return `<div class="tp">${full(v)}</div><div class="${cls(ch)}">${pct(ch)} <span class="dim">vs start</span></div><div class="tt">${fmtTime(t)}</div>`;
      return `<div class="tp">${full(v)}</div><div class="tt">${fmtTime(pt.time)} candle</div><div class="ohlc"><span>Open</span><b>${money(pt.open, 4)}</b><span>High</span><b>${money(pt.high, 4)}</b><span>Low</span><b>${money(pt.low, 4)}</b><span>Close</span><b>${money(pt.close, 4)}</b><span>Listings</span><b>${pt.volume || '—'}</b></div>`;
    },
    onMove: legend,
  });
  $('#ctype').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $('#ctype .on').classList.remove('on'); b.classList.add('on'); type = b.dataset.t; draw(); });
  $('#cint').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $('#cint .on').classList.remove('on'); b.classList.add('on'); interval = +b.dataset.i; draw(); });
  draw();
}

/* ---------- demo data (only used when data/latest.json is missing) ---------- */
function makeDemo() {
  const ids = ['netherite_ingot', 'elytra', 'totem_of_undying', 'diamond', 'mace', 'trident', 'enchanted_golden_apple', 'shulker_box', 'beacon', 'ender_pearl', 'gold_block', 'iron_ingot', 'emerald', 'obsidian', 'end_crystal', 'experience_bottle', 'ancient_debris', 'golden_apple', 'spawner', 'nether_star'];
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const now = Date.now(), items = [];
  ids.forEach((id, k) => {
    let p = Math.round(1000 * Math.pow(1.9, 20 - k) * (0.5 + rnd())) / 10 + 50; const hist = [];
    for (let t = now - 3 * DAY; t <= now; t += 20 * 60e3) { p *= 1 + (rnd() - 0.5) * 0.04; hist.push([t, +p.toPrecision(5), Math.round(5 + rnd() * 40), null, null]); }
    const ser = cleanSeries(hist), last = ser[ser.length - 1], p24 = at(ser, now - DAY);
    items.push({ id, name: id.split('_').map(w => w[0].toUpperCase() + w.slice(1)).join(' '), ticker: id.replace(/_/g, '').slice(0, 4).toUpperCase(), price: last.price, lowest: last.raw,
      change24h: (last.price - p24.price) / p24.price * 100, change7d: null, listings: last.listings, onSale: last.listings * 3, listedValue: Math.round(last.price * last.listings * 3),
      bid: last.price * 0.9, orders: 3, demand: 500, confidence: 'searched', active: true, points: hist.length, firstSeen: hist[0][0], spark: ser.slice(-40).map(p => p.price),
      high24h: null, low24h: null, changeBasis: '24h', _hist: hist, _book: [[last.price * 0.9, 300], [last.price * 0.85, 900], [last.price * 0.8, 2000]] });
  });
  const changes = items.map(i => i.change24h);
  let v = 1000; const idx = []; for (let t = now - 3 * DAY; t <= now; t += HOUR) { v *= 1 + (rnd() - 0.5) * 0.01; idx.push([t, +v.toFixed(2)]); }
  return { demo: true, generatedAt: now, ahSnapshotAt: now, server: null, items, _index: { members: ids, points: idx },
    market: { items: items.length, listedValue: items.reduce((s, i) => s + i.listedValue, 0), advancers: changes.filter(c => c > 0.05).length, decliners: changes.filter(c => c < -0.05).length, unchanged: changes.filter(c => Math.abs(c) <= 0.05).length } };
}

/* ---------- router ---------- */
function route() {
  killCharts(); window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  const m = location.hash.match(/^#\/item\/(.+)$/);
  app.style.animation = 'none'; void app.offsetWidth; app.style.animation = '';
  const page = m ? 'item' : location.hash === '#/richest' ? 'richest' : location.hash === '#/orders' ? 'orders' : 'home';
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === page));
  if (page === 'richest') { document.title = 'Richest Players · Donut Stocks'; renderRichest(); return; }
  if (page === 'orders') { document.title = 'Whale Orders · Donut Stocks'; renderOrders(); return; }
  if (m) { const id = decodeURIComponent(m[1]); const it = state.byId.get(id); document.title = it ? `${it.ticker} ${money(it.price)} · ${it.name} · Donut Stocks` : 'Donut Stocks'; renderItem(id); }
  else { document.title = 'Donut Stocks · DonutSMP Market Terminal'; renderHome(); }
}
window.addEventListener('hashchange', route);

(async () => {
  await loadData(true); route();
  setInterval(async () => { const prev = await loadData(false); if (!location.hash.startsWith('#/item/') && $('#tbody')) { drawTable(); flashChanges(prev); } }, 60e3);
  setInterval(liveTick, 120e3); setTimeout(liveTick, 4000);
  setInterval(renderStatus, 15e3);
})();
