// Small helpers shared by the SVG charts (ColumnChart, BubbleChart).

// A "nice" axis from 0 up to at least `max`: steps of 1, 2, 2.5 or 5 × 10^n,
// so ticks read 0 / 10 / 20 / 30 rather than 0 / 7 / 14 / 21.
// integer = true never uses fractional steps (counts of things).
//   niceScale(21)  → { max: 30, step: 10, ticks: [0, 10, 20, 30] }
export function niceScale(max, { ticks = 4, integer = false } = {}) {
  if (!(max > 0)) {
    const step = 1;
    return { max: ticks * step, step, ticks: Array.from({ length: ticks + 1 }, (_, i) => i * step) };
  }
  const raw = max / ticks;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const multipliers = integer ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10];
  let step = multipliers.map((m) => m * pow).find((s) => s >= raw);
  if (integer) step = Math.max(1, Math.round(step));
  const top = Math.ceil(max / step) * step;
  const list = [];
  for (let v = 0; v <= top + step / 2; v += step) list.push(Math.round(v * 1000) / 1000);
  return { max: top, step, ticks: list };
}

// Rough width of a label in px at the chart's 11px font, used only to decide
// whether a label fits (never to clip it).
export function textWidth(text, px = 11) {
  return String(text).length * px * 0.58;
}

// Keeps a tooltip's centre inside the chart: half its width from each edge.
export function clampTip(x, width, half = 80) {
  return Math.min(Math.max(x, half), Math.max(half, width - half));
}

// Places one label beside each bubble without overlapping another label or
// bubble: tries right, left, above, then below the bubble. A label that fits
// nowhere is left out (null); its name is still in the tooltip and the table.
//   items:  [{ key, cx, cy, r, text }]   in priority order (biggest first)
//   bounds: { left, top, right, bottom } of the plot area
//   → { [key]: { x, y, anchor } | null }
export function placeLabels(items, bounds) {
  const GAP = 6;
  const H = 14;                 // label box height at 11px
  const placed = [];            // boxes taken by labels
  const circles = items.map((p) => ({ x1: p.cx - p.r, y1: p.cy - p.r, x2: p.cx + p.r, y2: p.cy + p.r, key: p.key }));
  const overlaps = (a, b) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
  const inside = (b) => b.x1 >= bounds.left && b.x2 <= bounds.right && b.y1 >= bounds.top && b.y2 <= bounds.bottom;
  const out = {};

  for (const p of items) {
    const w = textWidth(p.text);
    const options = [
      { x: p.cx + p.r + GAP, y: p.cy, anchor: 'start', box: { x1: p.cx + p.r + GAP, y1: p.cy - H / 2, x2: p.cx + p.r + GAP + w, y2: p.cy + H / 2 } },
      { x: p.cx - p.r - GAP, y: p.cy, anchor: 'end', box: { x1: p.cx - p.r - GAP - w, y1: p.cy - H / 2, x2: p.cx - p.r - GAP, y2: p.cy + H / 2 } },
      { x: p.cx, y: p.cy - p.r - GAP - H / 2, anchor: 'middle', box: { x1: p.cx - w / 2, y1: p.cy - p.r - GAP - H, x2: p.cx + w / 2, y2: p.cy - p.r - GAP } },
      { x: p.cx, y: p.cy + p.r + GAP + H / 2, anchor: 'middle', box: { x1: p.cx - w / 2, y1: p.cy + p.r + GAP, x2: p.cx + w / 2, y2: p.cy + p.r + GAP + H } },
    ];
    const fit = options.find((o) => inside(o.box)
      && !placed.some((b) => overlaps(o.box, b))
      && !circles.some((c) => c.key !== p.key && overlaps(o.box, c)));
    if (fit) placed.push(fit.box);
    out[p.key] = fit ? { x: fit.x, y: fit.y, anchor: fit.anchor } : null;
  }
  return out;
}
