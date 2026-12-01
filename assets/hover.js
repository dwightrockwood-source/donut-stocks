// Smooth "ride the line" hover for lightweight-charts.
// The built-in crosshair snaps from bar to bar. This overlay reads the fractional position of the
// mouse on the time scale, interpolates the price between the two nearest points, and eases a
// glowing dot, crosshair and tooltip toward it every animation frame.
const lerp = (a, b, k) => a + (b - a) * k;

export function attachHover(chart, el, opts) {
  // opts: { series: () => seriesForCoords, data: () => [{time, value, ...}], color: () => css color,
  //         format: v => string, tooltip: (pt, interp) => html, onMove: (pt|null) => void }
  const wrap = document.createElement('div'); wrap.className = 'hov';
  const cv = document.createElement('canvas'); const tip = document.createElement('div'); tip.className = 'hov-tip';
  const pill = document.createElement('div'); pill.className = 'hov-pill';
  const tpill = document.createElement('div'); tpill.className = 'hov-tpill';
  wrap.append(cv, tip, pill, tpill); el.style.position = 'relative'; el.appendChild(wrap);
  const ctx = cv.getContext('2d');
  const dpr = () => window.devicePixelRatio || 1;
  let target = null, cur = null, alpha = 0, raf = 0, mouseX = null, mouseY = null;

  function size() {
    const w = el.clientWidth, h = el.clientHeight;
    cv.width = w * dpr(); cv.height = h * dpr(); cv.style.width = w + 'px'; cv.style.height = h + 'px';
  }
  new ResizeObserver(size).observe(el); size();

  function valueAtTime(data, t) {
    if (!data.length) return null;
    if (t <= data[0].time) return { v: data[0].value, pt: data[0] };
    if (t >= data[data.length - 1].time) return { v: data[data.length - 1].value, pt: data[data.length - 1] };
    let lo = 0, hi = data.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (data[m].time <= t) lo = m; else hi = m; }
    const a = data[lo], b = data[hi], k = (t - a.time) / (b.time - a.time);
    return { v: a.value + (b.value - a.value) * k, pt: k < 0.5 ? a : b };
  }

  function compute() {
    if (mouseX == null) return null;
    const ts = chart.timeScale(), data = opts.data(); if (!data.length) return null;
    const paneW = ts.width();
    const x = Math.max(0, Math.min(paneW, mouseX));
    const L = ts.coordinateToLogical(x); if (L == null) return null;
    const f = Math.floor(L), c = Math.ceil(L);
    const tf = ts.coordinateToTime(ts.logicalToCoordinate(f)), tc = ts.coordinateToTime(ts.logicalToCoordinate(c));
    let t;
    if (tf != null && tc != null && tc !== tf) t = tf + (tc - tf) * (L - f);
    else t = tf ?? tc;
    if (t == null) { t = L < 0 ? data[0].time : data[data.length - 1].time; }
    const r = valueAtTime(data, t); if (!r) return null;
    const s = opts.series(); const y = s.priceToCoordinate(r.v); if (y == null) return null;
    const tx = ts.timeToCoordinate(Math.min(Math.max(t, data[0].time), data[data.length - 1].time));
    return { x: tx ?? x, y, v: r.v, t, pt: r.pt, paneW, paneH: el.clientHeight - ts.height() };
  }

  function draw() {
    raf = 0;
    if (!el.isConnected) return;
    try { target = compute(); } catch { target = null; }
    if (target) { cur = cur ? { ...target, x: lerp(cur.x, target.x, 0.32), y: lerp(cur.y, target.y, 0.32), v: lerp(cur.v, target.v, 0.32) } : { ...target }; }
    alpha = lerp(alpha, target ? 1 : 0, 0.22);
    const W = cv.width, H = cv.height, d = dpr(); ctx.clearRect(0, 0, W, H);
    if (cur && alpha > 0.01) {
      const color = opts.color(); const { x, y, paneW, paneH } = cur;
      ctx.save(); ctx.scale(d, d); ctx.globalAlpha = alpha;
      // vertical gradient crosshair
      const g = ctx.createLinearGradient(0, 0, 0, paneH); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.5, 'rgba(255,255,255,.28)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.strokeStyle = g; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, paneH); ctx.stroke();
      // horizontal dashed line
      ctx.setLineDash([3, 4]); ctx.strokeStyle = 'rgba(255,255,255,.18)'; ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(paneW, y + 0.5); ctx.stroke(); ctx.setLineDash([]);
      // glow + dot
      const pulse = 1 + 0.15 * Math.sin(performance.now() / 220);
      const rg = ctx.createRadialGradient(x, y, 0, x, y, 18 * pulse); rg.addColorStop(0, color.replace(')', ',.55)').replace('rgb(', 'rgba(')); rg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(x, y, 18 * pulse, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#0b0e14'; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y, 1.8, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      // price pill on the right axis, time pill on the bottom axis
      pill.style.opacity = alpha; pill.style.transform = `translate(${paneW + 2}px, ${y - 11}px)`; pill.style.background = color; pill.textContent = opts.format(cur.v);
      tpill.style.opacity = alpha; tpill.textContent = fmtTime(target ? target.t : cur.t);
      tpill.style.transform = `translate(${Math.max(0, Math.min(paneW - tpill.offsetWidth, x - tpill.offsetWidth / 2))}px, ${paneH + 3}px)`;
      // tooltip follows the dot, flips near the edges
      if (target) tip.innerHTML = opts.tooltip(target.pt, cur.v, target.t);
      const tw = tip.offsetWidth, th = tip.offsetHeight;
      let tx = x + 18, ty = y - th - 14;
      if (tx + tw > paneW - 4) tx = x - tw - 18;
      if (ty < 4) ty = y + 16;
      if (ty + th > paneH) ty = paneH - th - 4;
      tip.style.opacity = alpha; tip.style.transform = `translate(${tx}px, ${ty}px)`;
    } else { tip.style.opacity = 0; pill.style.opacity = 0; tpill.style.opacity = 0; }
    opts.onMove?.(target);
    if (target || alpha > 0.01) raf = requestAnimationFrame(draw);
  }
  const kick = () => { if (!raf) raf = requestAnimationFrame(draw); };
  const move = (cx, cy) => { const r = el.getBoundingClientRect(); mouseX = cx - r.left; mouseY = cy - r.top; kick(); };
  el.addEventListener('mousemove', e => move(e.clientX, e.clientY));
  el.addEventListener('touchmove', e => { const t = e.touches[0]; if (t) move(t.clientX, t.clientY); }, { passive: true });
  el.addEventListener('mouseleave', () => { mouseX = null; kick(); });
  el.addEventListener('touchend', () => { mouseX = null; kick(); });
  return { refresh: kick, hoverAt: (x, y) => move(el.getBoundingClientRect().left + x, el.getBoundingClientRect().top + y) };
}

export function fmtTime(t) { // t is "local-shifted" seconds, so read it with UTC getters
  const d = new Date(t * 1000);
  const mon = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  return `${mon} ${d.getUTCDate()} · ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}
