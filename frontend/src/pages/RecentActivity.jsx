// Phase 12: "Recent Activity" card on My Dashboard (design:
// Trainee_dashboard.png). The trainee's last 8 events from GET /api/me/activity:
// course progress, quiz attempts, feedback and plan assignments, newest first.
// Only the trainee's own rows; nothing new is stored to build it.
import { Link } from 'react-router-dom';
import Button from '../components/Button';
import Icon from '../components/Icon';
import useFetch from '../hooks/useFetch';
import { timeAgo } from '../utils/format';

// One event → { icon, text, to }
function describe(e) {
  const course = <strong>{e.courseName}</strong>;
  const toCourse = `/materials?course=${e.courseId}`;
  switch (e.type) {
    case 'progress':
      if (e.completionPct >= 100) return { icon: 'check', text: <>Completed {course}</>, to: toCourse };
      if (e.completionPct === 0) return { icon: 'play', text: <>Opened {course}</>, to: toCourse };
      return { icon: 'play', text: <>Reached {e.completionPct}% in {course}</>, to: toCourse };
    case 'quiz':
      return e.passed
        ? { icon: 'check', text: <>Passed the {course} quiz ({e.score}/{e.total})</>, to: toCourse }
        : { icon: 'refresh', text: <>Tried the {course} quiz ({e.score}/{e.total})</>, to: toCourse };
    case 'feedback':
      return { icon: 'star', text: <>Rated {course} {e.rating} out of 5</>, to: toCourse };
    case 'assigned':
      return { icon: 'layers', text: <>Assigned <strong>{e.planName}</strong></>, to: `/materials?plan=${e.planId}` };
    default:
      return null;
  }
}

export default function RecentActivity() {
  const { data, error, loading, reload } = useFetch('/me/activity');
  const items = (data?.activity || []).map((e) => ({ e, view: describe(e) })).filter((x) => x.view);

  return (
    <section className="card panel" aria-labelledby="activity-title">
      <h2 id="activity-title" className="panel__title">Recent activity</h2>
      <div className="panel__body">
        {loading && !data && <p className="loading-text">Loading…</p>}
        {error && (
          <div className="inline-error inline-error--row" role="alert">
            <span>{error}</span>
            <Button variant="secondary" size="sm" onClick={reload}>Try again</Button>
          </div>
        )}
        {data && items.length === 0 && (
          <div className="empty-state">
            <strong>No activity yet</strong>
            <span>Open a course to get started. Your progress, quizzes and ratings will show here.</span>
          </div>
        )}
        {items.length > 0 && (
          <ul className="activity-list">
            {items.map(({ e, view }) => (
              <li key={`${e.type}-${e.courseId || e.planId}-${e.at}`} className="activity-item">
                <span className={`activity-item__icon activity-item__icon--${e.type}`} aria-hidden="true">
                  <Icon name={view.icon} size={14} />
                </span>
                <div className="activity-item__text">
                  <Link to={view.to} className="activity-item__link">{view.text}</Link>
                  <span className="table__sub">
                    {e.type !== 'assigned' && e.planName ? `${e.planName} · ` : ''}{timeAgo(e.at)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
