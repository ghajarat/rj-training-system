// Phase 12: the three status cards at the top of User Management (design:
// User_man.png; GP1 Fig. 34 "system status cards"). All three read the same
// GET /api/system/health that the System Health page uses, so the numbers
// match it, and each card links there for the details.
//
//   System Status      overall OK / Warning / Error, and which checks need a look
//   AI Knowledge Base  SOP documents, share indexed (ready), last upload
//   Active users       signed-in users seen in the last 15 minutes, API p95
//
// The design's "Active Sessions 412 · +18% vs avg" has no source: the API
// keeps no session table (JWTs are stateless). "Active users" counts distinct
// users who made a request recently, measured in memory since the API started.
import { Link } from 'react-router-dom';
import useFetch from '../../hooks/useFetch';
import { plural, timeAgo } from '../../utils/format';

const HEADLINE = {
  ok: 'All systems operational',
  warning: 'Working, needs a look',
  error: 'Something is not working',
};

const CHECK_NAMES = {
  database: 'Database', migrations: 'Migrations', sopIndex: 'SOP index', ai: 'AI services',
  sentiment: 'Sentiment', storage: 'File storage', accounts: 'Accounts', server: 'API server',
};

function Card({ tone, label, value, foot }) {
  return (
    <Link to="/admin/system-health" className="card status-card">
      <span className="status-card__label">
        <span className={`status-card__dot status-card__dot--${tone}`} aria-hidden="true" />
        {label}
      </span>
      <strong className="status-card__value">{value}</strong>
      <span className="status-card__foot">{foot}</span>
    </Link>
  );
}

export default function StatusCards() {
  const { data, error } = useFetch('/system/health');

  if (error) {
    return (
      <div className="status-cards">
        <Card tone="neutral" label="System Status" value="Status unavailable" foot={error} />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="status-cards" aria-busy="true">
        {['System Status', 'AI Knowledge Base', 'Active users'].map((label) => (
          <Card key={label} tone="neutral" label={label} value="…" foot="Checking…" />
        ))}
      </div>
    );
  }

  const { checks } = data;
  const needsLook = Object.entries(checks)
    .filter(([, c]) => c.status !== 'ok')
    .map(([key]) => CHECK_NAMES[key] || key);

  const sop = checks.sopIndex || {};
  const total = sop.total ?? 0;
  const indexedPct = total ? Math.round(((sop.ready ?? 0) / total) * 100) : 0;

  const server = checks.server || {};
  const p95 = server.apiLatencyMs?.samples > 0 ? `API p95 ${server.apiLatencyMs.p95} ms` : 'No requests measured yet';

  return (
    <div className="status-cards">
      <Card
        tone={data.status === 'ok' ? 'success' : data.status === 'warning' ? 'warning' : 'danger'}
        label="System Status"
        value={HEADLINE[data.status]}
        foot={needsLook.length ? `Check: ${needsLook.join(', ')}` : `${Object.keys(checks).length} checks passed · ${timeAgo(data.checkedAt)}`}
      />
      <Card
        tone={sop.status === 'ok' ? 'success' : sop.status === 'warning' ? 'warning' : 'danger'}
        label="AI Knowledge Base"
        value={total ? `${plural(total, 'doc')} · ${indexedPct}% indexed` : 'No SOPs uploaded'}
        foot={sop.lastUploadAt ? `Last upload: ${timeAgo(sop.lastUploadAt)}` : 'Upload SOPs in the SOP Library'}
      />
      <Card
        tone="neutral"
        label="Active users"
        value={server.activeUsers ?? '—'}
        foot={`Last ${server.activeWindowMinutes ?? 15} min · ${p95}`}
      />
    </div>
  );
}
