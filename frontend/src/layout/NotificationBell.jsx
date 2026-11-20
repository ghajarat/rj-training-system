// The bell in the top bar (Phase 9): unread count, and a dropdown with the
// newest notifications.
//
// The count is refreshed every 60 seconds, when the browser tab comes back
// into view, and whenever a notification is marked read anywhere in the app
// (NOTIFICATIONS_CHANGED_EVENT). Polling, not a live connection: one small
// request a minute is plenty for training reminders and keeps the server
// simple.
//
// Clicking a notification marks it read and opens its link (always a path
// inside the app, checked by the server).
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { getErrorMessage } from '../api/client';
import {
  NOTIFICATIONS_CHANGED_EVENT, listNotifications, markAllNotificationsRead, setNotificationRead,
} from '../api/notifications';
import Icon from '../components/Icon';
import { timeAgo } from '../utils/format';
import './NotificationBell.css';

const POLL_MS = 60 * 1000;
const PANEL_SIZE = 8;

export default function NotificationBell() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({ data: null, error: null });
  const [busy, setBusy] = useState(false);
  const wrapRef = useRef(null);
  const buttonRef = useRef(null);

  const load = useCallback(() => {
    listNotifications({ pageSize: PANEL_SIZE })
      .then((data) => setState({ data, error: null }))
      .catch((err) => setState((prev) => ({ data: prev.data, error: getErrorMessage(err) })));
  }, []);

  // First load, polling, tab focus and changes made elsewhere.
  useEffect(() => {
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, POLL_MS);
    const onVisible = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, load);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, load);
    };
  }, [load]);

  // Close on outside click or Esc.
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (!wrapRef.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const toggle = () => {
    if (!open) load();   // fresh list every time it opens
    setOpen(!open);
  };

  const openItem = (item) => {
    setOpen(false);
    if (!item.isRead) {
      // The link still opens if marking read fails; the next poll retries the count.
      setNotificationRead(item.id, true).catch(() => {});
    }
    if (item.link) navigate(item.link);
  };

  const readAll = async () => {
    setBusy(true);
    try {
      await markAllNotificationsRead();
    } catch (err) {
      setState((prev) => ({ ...prev, error: getErrorMessage(err) }));
    } finally {
      setBusy(false);
    }
  };

  const unread = state.data?.unreadCount || 0;
  const items = state.data?.notifications || [];
  const badge = unread > 99 ? '99+' : String(unread);

  return (
    <div className="bell" ref={wrapRef}>
      <button
        ref={buttonRef}
        type="button"
        className="topbar__icon-btn bell__button"
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
      >
        <Icon name="bell" size={17} />
        {unread > 0 && <span className="bell__badge" aria-hidden="true">{badge}</span>}
      </button>

      {open && (
        <div className="bell__panel" role="dialog" aria-label="Notifications">
          <div className="bell__head">
            <strong>Notifications</strong>
            <button type="button" className="bell__text-btn" onClick={readAll} disabled={busy || unread === 0}>
              Mark all read
            </button>
          </div>

          {state.error && <p className="bell__note bell__note--error" role="alert">{state.error}</p>}
          {!state.data && !state.error && <p className="bell__note">Loading…</p>}
          {state.data && items.length === 0 && (
            <div className="bell__empty">
              <Icon name="bell" size={20} />
              <span>You’re all caught up. Nothing new yet.</span>
            </div>
          )}

          {items.length > 0 && (
            <ul className="bell__list">
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className={`bell__item ${item.isRead ? '' : 'is-unread'}`}
                    onClick={() => openItem(item)}
                  >
                    <span className="bell__dot" aria-hidden="true" />
                    <span className="bell__body">
                      <span className="bell__message">{item.message}</span>
                      <span className="bell__time">
                        {!item.isRead && <span className="sr-only">Unread. </span>}
                        {timeAgo(item.createdAt)}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <Link to="/notifications" className="bell__footer" onClick={() => setOpen(false)}>
            View all notifications <Icon name="arrowRight" size={14} />
          </Link>
        </div>
      )}
    </div>
  );
}
