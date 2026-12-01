// Shared by the collector (Node) and the website (browser).
// Raw Donut API points are noisy. Items the bots search directly are exact, but most items come from
// a page-by-page sweep that only sees part of the auction house. A sweep can miss the cheap stacks
// (so the "lowest" it sees is too high) but every price it sees is a real listing. So the market
// price is the lower quartile of the last 12 hours of snapshots, and points far away from it are
// marked as outliers and left out of the candles. One weird snapshot can't fake a +5000% move.
export const HOUR = 3600e3, DAY = 24 * HOUR;
const WINDOW = 12 * HOUR, MAX_WIN = 16, BAND = 2.5;

const quantile = (a, q) => { const s = [...a].sort((x, y) => x - y); const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };

// points: [[t, price, listings, onSale, bid, exact], ...] sorted by t
// exact = 1 when the price came from an in-game search (the true lowest). For older points we
// treat listings === 45 as a search result, because a search returns at most 45 offers.
// returns [{t, raw, price (market price), listings, onSale, bid, exact, outlier, warm}]
export function cleanSeries(points) {
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const [t, raw, listings, onSale, bid, ex] = points[i];
    const exact = ex === 1 || listings === 45;
    const win = [], wex = [];
    for (let j = i; j >= 0 && win.length < MAX_WIN && points[j][0] >= t - WINDOW; j--) {
      win.push(points[j][1]);
      if ((points[j][5] === 1 || points[j][2] === 45) && wex.length < 3) wex.push(points[j][1]);
    }
    let price;
    if (wex.length) price = quantile(wex, 0.5);
    else price = win.length >= 3 ? quantile(win, 0.25) : Math.min(...win);
    const outlier = !exact && win.length >= 3 && (raw > price * BAND || raw < price / BAND);
    out.push({ t, raw, price, listings, onSale, bid, exact, outlier, warm: i < 2 });
  }
  return out;
}

export function at(series, t) { // last element with .t <= t
  let lo = 0, hi = series.length - 1, ans = null;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (series[m].t <= t) { ans = series[m]; lo = m + 1; } else hi = m - 1; }
  return ans;
}

// OHLC candles from non-outlier raw prices, bucket in ms. Volume = max listings seen.
export function candles(series, bucket) {
  const map = new Map();
  for (const p of series) {
    if (p.outlier) continue;
    const b = Math.floor(p.t / bucket) * bucket; let c = map.get(b);
    if (!c) map.set(b, c = { time: b / 1000, open: p.raw, high: p.raw, low: p.raw, close: p.raw, volume: 0 });
    c.high = Math.max(c.high, p.raw); c.low = Math.min(c.low, p.raw); c.close = p.raw;
    c.volume = Math.max(c.volume, p.listings || 0);
  }
  return [...map.values()].sort((a, b) => a.time - b.time);
}
