// Notifications page (Phase 9), every role, /notifications. The full list
// behind the bell's "View all": All / Unread tabs, paging, mark one read or
// unread, mark all read. Only the signed-in user's own notifications.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getErrorMessage } from '../../api/client';
import {
  NOTIFICATIONS_CHANGED_EVENT, markAllNotificationsRead, setNotificationRead,
} from '../../api/notifications';
import Button from '../../components/Button';
import Icon from '../../components/Icon';
import Pagination from '../../components/Pagination';
import useFetch from '../../hooks/useFetch';
import { formatDateTime, timeAgo } from '../../utils/format';
import PageHeader from '../PageHeader';
import '../training/training.css';
import './notifications.css';

const PAGE_SIZE = 20;
const TABS = [
  { key: 'all', label: 'All' },
  { key: 'unread', label: 'Unread' },
];

export default function Notifications() {
  const navigate = useNavigate();
  const [status, setStatus] = useState('all');
  const [page, setPage] = useState(1);
  const [actionError, setActionError] = useState(null);
  const [busyId, setBusyId] = useState(null);

  const list = useFetch('/notifications', { status, page, pageSize: PAGE_SIZE });
  const { reload } = list;

  // A change made from the bell (or this page) reloads the list.
  useEffect(() => {
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, reload);
    return () => window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, reload);
  }, [reload]);

  const data = list.data;
  const items = data?.notifications || [];
  const unread = data?.unreadCount ?? 0;

  const run = async (id, action) => {
    setActionError(null);
    setBusyId(id);
    try {
      await action();
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const toggleRead = (item) => run(item.id, () => setNotificationRead(item.id, !item.isRead));
  const readAll = () => run('all', markAllNotificationsRead);

  const openItem = (item) => {
    if (!item.isRead) setNotificationRead(item.id, true).catch(() => {});
    navigate(item.link);
  };

  const changeTab = (key) => {
    setStatus(key);
    setPage(1);
  };

  return (
    <>
      <PageHeader
        eyebrow="Workspace"
        title="Notifications"
        subtitle="Assignments, due dates, completions and other updates about your training, newest first."
        actions={(
          <Button variant="secondary" icon="check" onClick={readAll}
            loading={busyId === 'all'} disabled={unread === 0}>
            Mark all read
          </Button>
        )}
      />

      <section className="card panel">
        <div className="toolbar">
          <div className="tab-filter" role="group" aria-label="Show notifications">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                className={`tab-filter__tab ${status === t.key ? 'is-current' : ''}`}
                aria-pressed={status === t.key}
                onClick={() => changeTab(t.key)}
              >
                {t.label}
                {t.key === 'unread' && data && <span className="tab-filter__count">{unread}</span>}
              </button>
            ))}
          </div>
        </div>

        <div className="panel__body">
          {(list.error || actionError) && (
            <div className="inline-error inline-error--row" role="alert">
              <span>{actionError || list.error}</span>
              {list.error && <Button variant="secondary" size="sm" onClick={reload}>Try again</Button>}
            </div>
          )}

          {!data && !list.error && <p className="loading-text">Loading notifications…</p>}

          {data && items.length === 0 && (
            <div className="empty-state">
              <Icon name="bell" size={22} />
              <strong>{status === 'unread' ? 'No unread notifications' : 'No notifications yet'}</strong>
              <span>
                {status === 'unread'
                  ? 'You have read everything.'
                  : 'You will be told here about new assignments, due dates and completed plans.'}
              </span>
            </div>
          )}

          {items.length > 0 && (
            <ul className={`notif-list ${list.loading ? 'is-loading' : ''}`} aria-busy={list.loading}>
              {items.map((item) => (
                <li key={item.id} className={`notif ${item.isRead ? '' : 'is-unread'}`}>
                  <span className="notif__dot" aria-hidden="true" />
                  <div className="notif__body">
                    {item.link ? (
                      <button type="button" className="notif__message notif__message--link" onClick={() => openItem(item)}>
                        {item.message}
                      </button>
                    ) : (
                      <span className="notif__message">{item.message}</span>
                    )}
                    <span className="notif__time" title={formatDateTime(item.createdAt)}>
                      {!item.isRead && <span className="sr-only">Unread. </span>}
                      {timeAgo(item.createdAt)}
                    </span>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => toggleRead(item)}
                    loading={busyId === item.id} disabled={busyId !== null}>
                    {item.isRead ? 'Mark unread' : 'Mark read'}
                  </Button>
                </li>
              ))}
            </ul>
          )}

          {data && (
            <Pagination pagination={data.pagination} onPageChange={setPage}
              itemLabel="notifications" disabled={list.loading} />
          )}
        </div>
      </section>
    </>
  );
}
