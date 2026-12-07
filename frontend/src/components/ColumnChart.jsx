// One series of columns over ordered categories (e.g. weeks), drawn in SVG.
//
//   <ColumnChart
//     label="Courses completed per week"            // accessible name
//     data={[{ key: '2026-11-02', label: '2 Nov', value: 12,
//              title: 'Week of 2 Nov', tip: [{ label: 'courses completed', value: 12 }] }]}
//     table={{ columns: ['Week', 'Courses'], rows: [['2 Nov', 12]] }}
//   />
//
// Follows the dataviz rules used across the app: one colour (Prom Gold) for
// one series, columns at most 24px wide with a 4px rounded top and a square
// base, hairline gridlines, clean tick values, only the latest and the
// highest column labelled, a tooltip on hover AND keyboard focus, and a
// table view with every value.
import { useState } from 'react';
import useElementWidth from '../hooks/useElementWidth';
import { clampTip, niceScale, textWidth } from '../utils/chart';
import { ChartTable, ChartTooltip, ChartViewToggle } from './ChartParts';
import './Chart.css';

const M = { top: 22, right: 8, bottom: 28, left: 34 };
const MAX_BAR = 24;
const RADIUS = 4;

// Rounded top corners, square at the baseline.
function columnPath(x, yTop, w, yBase) {
  const h = yBase - yTop;
  const r = Math.min(RADIUS, w / 2, h);
  return `M${x},${yBase} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + w - r} Q${x + w},${yTop} ${x + w},${yTop + r} V${yBase} Z`;
}

export default function ColumnChart({ label, data, table, height = 220, formatValue = (v) => v }) {
  const [ref, width] = useElementWidth();
  const [active, setActive] = useState(null);
  const [showTable, setShowTable] = useState(false);

  const n = data.length;
  const plotW = Math.max(width - M.left - M.right, 40);
  const plotH = height - M.top - M.bottom;
  const scale = niceScale(Math.max(0, ...data.map((d) => d.value)), { integer: true });
  const band = plotW / Math.max(n, 1);
  const barW = Math.min(MAX_BAR, band * 0.6);
  const xCenter = (i) => M.left + band * (i + 0.5);
  const y = (v) => M.top + plotH * (1 - v / scale.max);
  const base = M.top + plotH;

  // Label the latest column and the highest one (once if they are the same).
  const peak = data.reduce((best, d, i) => (d.value > data[best].value ? i : best), 0);
  const labelled = new Set([n - 1, peak].filter((i) => data[i] && data[i].value > 0));

  // Show every k-th x label so they never overlap.
  const widest = Math.max(...data.map((d) => textWidth(d.label)), 1);
  const every = Math.max(1, Math.ceil((widest + 10) / band));

  const tip = active !== null ? data[active] : null;

  return (
    <figure className="chart">
      <ChartViewToggle table={showTable} onChange={setShowTable} />
      <div ref={ref} className="chart__plot">
        {showTable ? (
          <ChartTable caption={label} columns={table.columns} rows={table.rows} />
        ) : (
          <>
            <svg width={width} height={height} role="img" aria-label={label}>
              {/* Gridlines and y ticks */}
              {scale.ticks.map((t) => (
                <g key={t}>
                  <line className={t === 0 ? 'chart__axis' : 'chart__grid'}
                    x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} />
                  <text className="chart__tick" x={M.left - 8} y={y(t)} dy="0.32em" textAnchor="end">
                    {formatValue(t)}
                  </text>
                </g>
              ))}

              {data.map((d, i) => {
                const x = xCenter(i);
                const isActive = active === i;
                return (
                  <g key={d.key}>
                    {isActive && (
                      <rect className="chart__band" x={x - band / 2} y={M.top} width={band} height={plotH} />
                    )}
                    {d.value > 0 && (
                      <path className={`chart__column ${isActive ? 'is-active' : ''}`}
                        d={columnPath(x - barW / 2, y(d.value), barW, base)} />
                    )}
                    {labelled.has(i) && (
                      <text className="chart__value" x={x} y={y(d.value) - 6} textAnchor="middle">
                        {formatValue(d.value)}
                      </text>
                    )}
                    {i % every === (n - 1) % every && (
                      <text className="chart__tick" x={x} y={base + 18} textAnchor="middle">{d.label}</text>
                    )}
                    {/* Hit target: the whole band, bigger than the column */}
                    <rect
                      className="chart__hit"
                      x={x - band / 2}
                      y={M.top}
                      width={band}
                      height={plotH}
                      tabIndex={0}
                      aria-label={`${d.title}: ${d.tip.map((r) => `${r.value} ${r.label}`).join(', ')}`}
                      onMouseEnter={() => setActive(i)}
                      onMouseLeave={() => setActive(null)}
                      onFocus={() => setActive(i)}
                      onBlur={() => setActive(null)}
                    />
                  </g>
                );
              })}
            </svg>
            {tip && (
              <ChartTooltip
                x={clampTip(xCenter(active), width)}
                y={Math.min(y(tip.value), base) - 10}
                title={tip.title}
                rows={tip.tip}
              />
            )}
          </>
        )}
      </div>
    </figure>
  );
}
