// Pieces shared by ColumnChart and BubbleChart.
//
//   <ChartTooltip x={…} y={…} title="Week of 3 Nov" rows={[{ label, value }]} />
//   <ChartTable caption="…" columns={['Week', 'Courses']} rows={[['3 Nov', 12]]} />
//   <ChartViewToggle table={showTable} onChange={setShowTable} />
//
// Tooltips only add detail on hover/focus: every value is also in the table
// view, so nothing can be read only by hovering.
import './Chart.css';

// Value first (strong), what it is second.
export function ChartTooltip({ x, y, title, rows }) {
  return (
    <div className="chart-tip" style={{ left: x, top: y }} role="presentation">
      <p className="chart-tip__title">{title}</p>
      {rows.map((r) => (
        <p key={r.label} className="chart-tip__row">
          <strong>{r.value}</strong> <span>{r.label}</span>
        </p>
      ))}
    </div>
  );
}

export function ChartTable({ caption, columns, rows }) {
  return (
    <div className="table-wrap chart-table">
      <table className="table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>{columns.map((c) => <th key={c} scope="col">{c}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={`${row[0]}-${r}`}>
              {row.map((cell, i) => (i === 0
                ? <th key={i} scope="row">{cell}</th>
                : <td key={i}>{cell}</td>))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ChartViewToggle({ table, onChange }) {
  return (
    <div className="chart-view" role="group" aria-label="Show as">
      <button type="button" className={!table ? 'is-current' : ''} aria-pressed={!table} onClick={() => onChange(false)}>
        Chart
      </button>
      <button type="button" className={table ? 'is-current' : ''} aria-pressed={table} onClick={() => onChange(true)}>
        Table
      </button>
    </div>
  );
}
