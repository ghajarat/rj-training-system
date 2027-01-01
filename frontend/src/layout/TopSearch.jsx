// Phase 12: the top-bar search (GP1 Table 32 "Top Bar: breadcrumbs, search,
// notifications, user pill"; design placeholder "Search courses, documents,
// people…").
//
// Pages from the sidebar are matched in the browser; courses, plans, SOPs
// and people come from GET /api/search, which only returns what the user's
// role may already see. Choosing a result opens the page that shows it.
//
// Keyboard: ↑/↓ move through the results, Enter opens one, Esc closes.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { search as searchApi } from '../api/account';
import { getErrorMessage } from '../api/client';
import { openDocument } from '../api/documents';
import { useAuth } from '../auth/useAuth';
import { ROLES } from '../auth/roles';
import Icon from '../components/Icon';
import useDebouncedValue from '../hooks/useDebouncedValue';
import { navFor } from './navigation';

const MIN_CHARS = 2;

// Where each kind of result opens, per role.
function targetsFor(role) {
  const trainee = role === ROLES.TRAINEE;
  return {
    course: (c) => (trainee ? `/materials?course=${c.id}` : `/plans/${c.planId}`),
    plan: (p) => (trainee ? `/materials?plan=${p.id}` : `/plans/${p.id}`),
    person: (u) => (role === ROLES.ADMIN
      ? `/admin/users?search=${encodeURIComponent(u.email)}`
      : `/trainees?search=${encodeURIComponent(u.email)}`),
  };
}

export default function TopSearch() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const listId = useId();
  const boxRef = useRef(null);
  const inputRef = useRef(null);

  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [result, setResult] = useState({ query: '', data: null, error: null });
  const query = useDebouncedValue(text.trim(), 250);

  // Ask the API once the user pauses typing. An older answer that arrives
  // after a newer query is dropped (AbortController).
  useEffect(() => {
    if (query.length < MIN_CHARS) return undefined;
    const controller = new AbortController();
    searchApi(query, controller.signal)
      .then((data) => setResult({ query, data: data.results, error: null }))
      .catch((err) => {
        if (controller.signal.aborted) return;
        setResult({ query, data: null, error: getErrorMessage(err) });
      });
    return () => controller.abort();
  }, [query]);

  // Close when clicking anywhere else.
  useEffect(() => {
    const onDown = (e) => { if (!boxRef.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const current = text.trim();
  const ready = current.length >= MIN_CHARS && result.query === current;
  const loading = current.length >= MIN_CHARS && !ready;

  // Flat list of { key, group, icon, label, sub, go } in display order.
  const items = useMemo(() => {
    if (current.length < MIN_CHARS) return [];
    const lower = current.toLowerCase();
    const to = targetsFor(user.role);
    const out = [];
    const add = (group, icon, list, label, sub, go) => list.forEach((x, i) => out.push({
      key: `${group}-${x.id ?? x.path ?? i}`, group, icon, label: label(x), sub: sub(x), go: () => go(x),
    }));

    const pages = navFor(user.role).flatMap((s) => s.items).filter((p) => p.label.toLowerCase().includes(lower));
    add('Pages', 'arrowRight', pages, (p) => p.label, () => 'Page', (p) => navigate(p.path));

    if (ready && result.data) {
      const r = result.data;
      add('Courses', 'book', r.courses, (c) => c.name, (c) => c.planName, (c) => navigate(to.course(c)));
      add('Training plans', 'layers', r.plans, (p) => p.name,
        (p) => (p.status === 'draft' ? 'Draft plan' : 'Training plan'), (p) => navigate(to.plan(p)));
      add('SOP documents', 'file', r.documents, (d) => d.title, () => 'Open the document',
        (d) => (user.role === ROLES.ADMIN ? navigate('/admin/sop-library') : openDocument(d.id).catch(() => {})));
      add('People', 'users', r.people, (u) => u.name,
        (u) => [u.role, u.department, u.isActive ? null : 'Deactivated'].filter(Boolean).join(' · '),
        (u) => navigate(to.person(u)));
    }
    return out;
  }, [current, ready, result, user.role, navigate]);

  const choose = (item) => {
    item.go();
    setOpen(false);
    setText('');
    inputRef.current?.blur();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (!items.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((a) => (a + 1) % items.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (a - 1 + items.length) % items.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(items[Math.min(active, items.length - 1)]);
    }
  };

  const showPanel = open && current.length >= MIN_CHARS;
  const activeItem = items[Math.min(active, items.length - 1)];

  return (
    <div className="topsearch" ref={boxRef}>
      <label className="topbar__search">
        <Icon name="search" size={15} />
        <span className="sr-only">Search courses, documents, people</span>
        <input
          ref={inputRef}
          type="search"
          placeholder="Search courses, documents, people…"
          value={text}
          maxLength={100}
          role="combobox"
          aria-expanded={showPanel}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showPanel && activeItem ? `${listId}-${activeItem.key}` : undefined}
          onChange={(e) => { setText(e.target.value); setOpen(true); setActive(0); }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
        />
      </label>

      {showPanel && (
        <div className="topsearch__panel">
          <ul id={listId} role="listbox" aria-label="Search results" className="topsearch__list">
            {items.map((item, i) => (
              <li key={item.key} role="presentation">
                {(i === 0 || items[i - 1].group !== item.group) && (
                  <p className="topsearch__group" role="presentation">{item.group}</p>
                )}
                <button
                  type="button"
                  id={`${listId}-${item.key}`}
                  role="option"
                  aria-selected={item === activeItem}
                  className={`topsearch__item ${item === activeItem ? 'is-active' : ''}`}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(item)}
                >
                  <Icon name={item.icon} size={15} />
                  <span className="topsearch__text">
                    <span className="topsearch__label">{item.label}</span>
                    {item.sub && <span className="topsearch__sub">{item.sub}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {loading && <p className="topsearch__note">Searching…</p>}
          {ready && result.error && <p className="topsearch__note text-danger" role="alert">{result.error}</p>}
          {ready && !result.error && items.length === 0 && (
            <p className="topsearch__note">No results for “{current}”.</p>
          )}
        </div>
      )}
    </div>
  );
}
