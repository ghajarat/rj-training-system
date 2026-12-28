// Shared layout for every signed-in page: 240px sidebar + top bar + content.
// Pages render into <Outlet />.
//
// Phase 12: the top-bar search works (TopSearch), and the automatic sign-out
// after 30 minutes without activity (NFR08) runs here, so it covers every
// signed-in page and nothing else.
//
// Phase 13: the small chat window (ChatWidget) is on every page except the
// AI Assistant page itself.
import { useCallback, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import useIdleLogout, { IDLE_TIMEOUT_MINUTES } from '../auth/useIdleLogout';
import BrandMark from '../components/BrandMark';
import Button from '../components/Button';
import Icon from '../components/Icon';
import Modal from '../components/Modal';
import ChatWidget from '../pages/assistant/ChatWidget';
import NotificationBell from './NotificationBell';
import TopSearch from './TopSearch';
import { initials } from '../utils/format';
import { navFor, titleFor } from './navigation';
import './AppShell.css';

export default function AppShell() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // The mobile drawer remembers which page it was opened on, so it closes
  // by itself as soon as the user navigates somewhere else.
  const [menuOpenOn, setMenuOpenOn] = useState(null);
  const menuOpen = menuOpenOn === pathname;
  const setMenuOpen = (open) => setMenuOpenOn(open ? pathname : null);

  const sections = navFor(user.role);
  const crumb = titleFor(pathname);
  const onAssistantPage = Boolean(useMatch('/assistant'));

  const handleLogout = () => {
    logout();
    navigate('/signin', { replace: true });
  };

  // NFR08
  const onIdle = useCallback(() => {
    logout(`You were signed out after ${IDLE_TIMEOUT_MINUTES} minutes without activity. Please sign in again.`);
    navigate('/signin', { replace: true });
  }, [logout, navigate]);
  const idle = useIdleLogout(onIdle);
  const countdown = idle.secondsLeft !== null
    ? `${Math.floor(idle.secondsLeft / 60)}:${String(idle.secondsLeft % 60).padStart(2, '0')}`
    : '';

  return (
    <div className={`shell ${menuOpen ? 'shell--menu-open' : ''}`}>
      <aside className="sidebar" aria-label="Main navigation">
        <div className="sidebar__brand">
          <BrandMark tone="light" />
        </div>

        <nav className="sidebar__nav">
          {sections.map((section) => (
            <div key={section.title} className="sidebar__section">
              <p className="sidebar__section-title">{section.title}</p>
              <ul>
                {section.items.map((item) => (
                  <li key={item.path}>
                    <NavLink
                      to={item.path}
                      className={({ isActive }) => `sidebar__link ${isActive ? 'is-active' : ''}`}
                    >
                      <Icon name={item.icon} size={16} />
                      <span>{item.label}</span>
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        <div className="sidebar__user">
          <span className="avatar avatar--sidebar">{initials(user.fullName)}</span>
          <span className="sidebar__user-text">
            <span className="sidebar__user-name">{user.fullName}</span>
            <span className="sidebar__user-meta">{user.department || user.role}</span>
          </span>
          <button type="button" className="sidebar__logout" onClick={handleLogout} aria-label="Sign out" title="Sign out">
            <Icon name="logout" size={16} />
          </button>
        </div>
      </aside>

      <div className="shell__backdrop" onClick={() => setMenuOpen(false)} aria-hidden="true" />

      <div className="shell__main">
        <header className="topbar">
          <button
            type="button"
            className="topbar__menu"
            onClick={() => setMenuOpen(!menuOpen)}
            aria-label="Open navigation"
            aria-expanded={menuOpen}
          >
            <Icon name="menu" size={18} />
          </button>

          <nav className="topbar__crumb" aria-label="Breadcrumb">
            <span>{crumb.section}</span>
            {crumb.label && <><span className="topbar__crumb-sep">›</span><strong>{crumb.label}</strong></>}
          </nav>

          <TopSearch />

          <div className="topbar__actions">
            <NotificationBell />
            <Link to="/settings" className="topbar__user" title="Settings">
              <span className="avatar">{initials(user.fullName)}</span>
              <span className="topbar__user-text">
                <span className="topbar__user-name">{user.fullName}</span>
                <span className="topbar__user-role">{user.role}</span>
              </span>
            </Link>
          </div>
        </header>

        <main className={`shell__content ${onAssistantPage ? '' : 'shell__content--chat-button'}`}>
          <Outlet />
        </main>
      </div>

      <ChatWidget hidden={onAssistantPage} />

      <Modal
        open={idle.secondsLeft !== null}
        size="sm"
        title="Are you still there?"
        onClose={idle.stayActive}
        footer={(
          <>
            <Button variant="secondary" onClick={handleLogout}>Sign out now</Button>
            <Button onClick={idle.stayActive}>Stay signed in</Button>
          </>
        )}
      >
        <p className="idle-warning" role="timer" aria-live="polite">
          For your security you will be signed out in <strong>{countdown}</strong> because there has been
          no activity for almost {IDLE_TIMEOUT_MINUTES} minutes.
        </p>
      </Modal>
    </div>
  );
}
