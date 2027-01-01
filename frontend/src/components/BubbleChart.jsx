// Bubbles on two value axes, sized by a third value, drawn in SVG.
//
//   <BubbleChart
//     label="Cost versus outcome per training plan"
//     points={[{ key, label: 'Cabin Safety', x: 64, y: 40, size: 17,
//                tip: [{ label: 'per trainee', value: 'JOD 64' }, …] }]}
//     xTitle="Cost per trainee (JOD)" yTitle="average completion" sizeTitle="trainees"
//     formatX={(v) => v} formatY={(v) => `${v}%`} yMax={100}
//     table={{ columns: [...], rows: [[...]] }}
//   />
//
// One colour (Prom Gold) for every bubble: the plans are told apart by their
// name written next to the bubble, not by colour. Names are placed so they
// never overlap (utils/chart.js placeLabels); one that fits nowhere is left
// to the tooltip and the table. Bubble AREA follows the
// size value. Each bubble has a 2px ring in the surface colour so
// overlapping bubbles stay visible, a hit area of at least 24px, a tooltip on
// hover and keyboard focus, and the table view lists every value.
import { useState } from 'react';
import useElementWidth from '../hooks/useElementWidth';
import { clampTip, niceScale, placeLabels } from '../utils/chart';
import { ChartTable, ChartTooltip, ChartViewToggle } from './ChartParts';
import './Chart.css';

const M = { top: 14, right: 16, bottom: 42, left: 42 };
const R_MIN = 6;
const R_MAX = 22;
const HIT_MIN = 12;   // radius → 24px target

export default function BubbleChart({
  label, points, xTitle, yTitle, sizeTitle, table,
  formatX = (v) => v, formatY = (v) => v, yMax = null, height = 280,
}) {
  const [ref, width] = useElementWidth();
  const [active, setActive] = useState(null);
  const [showTable, setShowTable] = useState(false);

  const plotW = Math.max(width - M.left - M.right, 60);
  const plotH = height - M.top - M.bottom;
  const xs = niceScale(Math.max(0, ...points.map((p) => p.x)) * 1.1);
  const ys = yMax ? { max: yMax, ticks: [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax) } : niceScale(Math.max(0, ...points.map((p) => p.y)) * 1.1);
  const maxSize = Math.max(1, ...points.map((p) => p.size));

  const sx = (v) => M.left + (v / xs.max) * plotW;
  const sy = (v) => M.top + plotH * (1 - v / ys.max);
  const radius = (s) => Math.max(R_MIN, R_MAX * Math.sqrt(s / maxSize));

  // Big bubbles first so small ones are drawn on top and stay reachable.
  const drawn = points
    .map((p) => ({ ...p, cx: sx(p.x), cy: sy(p.y), r: radius(p.size) }))
    .sort((a, b) => b.r - a.r);

  const labels = placeLabels(
    drawn.map((p) => ({ key: p.key, cx: p.cx, cy: p.cy, r: p.r, text: p.label })),
    { left: M.left, top: 0, right: width - M.right, bottom: M.top + plotH },
  );

  const tip = drawn.find((p) => p.key === active);

  return (
    <figure className="chart">
      <ChartViewToggle table={showTable} onChange={setShowTable} />
      <div ref={ref} className="chart__plot">
        {showTable ? (
          <ChartTable caption={label} columns={table.columns} rows={table.rows} />
        ) : (
          <>
            <svg width={width} height={height} role="img" aria-label={label}>
              {ys.ticks.map((t) => (
                <g key={`y${t}`}>
                  <line className={t === 0 ? 'chart__axis' : 'chart__grid'}
                    x1={M.left} x2={width - M.right} y1={sy(t)} y2={sy(t)} />
                  <text className="chart__tick" x={M.left - 8} y={sy(t)} dy="0.32em" textAnchor="end">{formatY(t)}</text>
                </g>
              ))}
              {xs.ticks.map((t) => (
                <text key={`x${t}`} className="chart__tick" x={sx(t)} y={M.top + plotH + 16} textAnchor="middle">
                  {formatX(t)}
                </text>
              ))}
              <text className="chart__title" x={M.left + plotW / 2} y={height - 6} textAnchor="middle">
                {xTitle.charAt(0).toUpperCase() + xTitle.slice(1)} →
              </text>

              {drawn.map((p) => (
                <circle key={p.key} className={`chart__bubble ${active === p.key ? 'is-active' : ''}`}
                  cx={p.cx} cy={p.cy} r={p.r} />
              ))}
              {drawn.map((p) => labels[p.key] && (
                <text key={`label-${p.key}`} className="chart__label" x={labels[p.key].x} y={labels[p.key].y}
                  dy="0.32em" textAnchor={labels[p.key].anchor}>
                  {p.label}
                </text>
              ))}
              {/* Hit targets last, so they sit above every label */}
              {drawn.map((p) => (
                <circle
                  key={`hit-${p.key}`}
                  className="chart__hit"
                  cx={p.cx}
                  cy={p.cy}
                  r={Math.max(p.r + 2, HIT_MIN)}
                  tabIndex={0}
                  aria-label={`${p.label}: ${p.tip.map((r) => `${r.value} ${r.label}`).join(', ')}`}
                  onMouseEnter={() => setActive(p.key)}
                  onMouseLeave={() => setActive(null)}
                  onFocus={() => setActive(p.key)}
                  onBlur={() => setActive(null)}
                />
              ))}
            </svg>
            {tip && (
              <ChartTooltip x={clampTip(tip.cx, width, 90)} y={tip.cy - tip.r - 8} title={tip.label} rows={tip.tip} />
            )}
            <p className="chart__caption">
              Higher: {yTitle} · Further right: {xTitle} · Bigger bubble: more {sizeTitle}
            </p>
          </>
        )}
      </div>
    </figure>
  );
}
