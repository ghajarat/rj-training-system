// Assistant Log (FR20) — review the AI Assistant's answers to improve them.
// Admin only, read-only, /admin/assistant-log, opened from the SOP Library.
//
// The usual workflow: open "Not found", see what people asked that the SOPs
// do not cover, then upload or update an SOP. The asker is shown by role
// only (the review is about answers, not people). Each search is audited.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Icon from '../../components/Icon';
import Input from '../../components/Input';
import Pagination from '../../components/Pagination';
import Select from '../../components/Select';
import useDebouncedValue from '../../hooks/useDebouncedValue';
import useFetch from '../../hooks/useFetch';
import { formatDateTime, timeAgo } from '../../utils/format';
import PageHeader from '../PageHeader';
import '../training/training.css';
import './admin.css';

const PAGE_SIZE = 20;
const NO_FILTERS = { documentId: '', from: '', to: '' };

// Tab key → summary field and badge.
const TABS = [
  { key: 'all',       label: 'All',       count: 'total' },
  { key: 'not_found', label: 'Not found', count: 'notFound' },
  { key: 'refused',   label: 'Refused',   count: 'refused' },
  { key: 'answered',  label: 'Answered',  count: 'answered' },
];
const OUTCOME_BADGE = {
  answered:  { label: 'Answered',  tone: 'success' },
  not_found: { label: 'Not found', tone: 'warning' },
  refused:   { label: 'Refused',   tone: 'danger' },
};

function Source({ citation }) {
  const where = [citation.section, citation.page && `p. ${citation.page}`].filter(Boolean).join(' · ');
  return (
    <li>
      <Icon name="file" size={12} /> {citation.title}
      {where && <span className="assistant-log__where"> — {where}</span>}
    </li>
  );
}

export default function AssistantLog() {
  const [outcome, setOutcome] = useState('not_found');
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState(NO_FILTERS);
  const [page, setPage] = useState(1);

  const debouncedSearch = useDebouncedValue(search.trim());
  const rangeError = filters.from && filters.to && filters.from > filters.to
    ? 'The start date must be on or before the end date.'
    : null;
  const params = { page, pageSize: PAGE_SIZE, outcome };
  if (debouncedSearch) params.search = debouncedSearch;
  if (filters.documentId) params.documentId = filters.documentId;
  if (!rangeError) {
    if (filters.from) params.from = filters.from;
    if (filters.to) params.to = filters.to;
  }

  const log = useFetch('/assistant-log', params);
  const documents = useFetch('/documents');
  const sopOptions = (documents.data?.documents || []).map((d) => ({ value: d.id, label: d.title }));

  const changeFilter = (key) => (event) => {
    setFilters((f) => ({ ...f, [key]: event.target.value }));
    setPage(1);
  };
  const changeTab = (key) => { setOutcome(key); setPage(1); };
  const isFiltered = Boolean(debouncedSearch || Object.values(filters).some(Boolean));
  const clearAll = () => { setSearch(''); setFilters(NO_FILTERS); setPage(1); };

  const data = log.data;
  const exchanges = data?.exchanges || [];

  return (
    <>
      <Link to="/admin/sop-library" className="back-link">
        <Icon name="chevronLeft" size={14} /> SOP Library
      </Link>
      <PageHeader
        eyebrow="AI Chatbot"
        title="Assistant Log"
        subtitle="Questions people asked the AI Assistant and how it answered, newest first. Use “Not found” to see what the SOPs do not cover yet."
      />

      <section className="card panel">
        <div className="toolbar">
          <div className="tab-filter" role="group" aria-label="Show answers">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                className={`tab-filter__tab ${outcome === t.key ? 'is-current' : ''}`}
                aria-pressed={outcome === t.key}
                onClick={() => changeTab(t.key)}
              >
                {t.label}
                {data && <span className="tab-filter__count">{data.summary[t.count]}</span>}
              </button>
            ))}
          </div>
        </div>

        <div className="filters filters--audit">
          <Input label="Search" icon="search" type="search" placeholder="Question or answer…"
            value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} maxLength={100} />
          <Select label="Cited SOP" value={filters.documentId} onChange={changeFilter('documentId')}
            placeholder="Any SOP" options={sopOptions} />
          <Input label="From" type="date" value={filters.from} onChange={changeFilter('from')} max={filters.to || undefined} />
          <Input label="To" type="date" value={filters.to} onChange={changeFilter('to')} min={filters.from || undefined}
            error={rangeError} />
          <Button variant="ghost" size="sm" onClick={clearAll} disabled={!isFiltered}>Clear</Button>
        </div>

        <div className="panel__body">
          {log.error && (
            <div className="inline-error inline-error--row" role="alert">
              <span>{log.error}</span>
              <Button variant="secondary" size="sm" onClick={log.reload}>Try again</Button>
            </div>
          )}

          {!data && !log.error && <p className="loading-text">Loading the assistant log…</p>}

          {data && exchanges.length === 0 && (
            <div className="empty-state">
              <strong>{isFiltered || outcome !== 'all' ? 'No answers match these filters' : 'No one has asked the assistant anything yet'}</strong>
              {isFiltered && <Button variant="secondary" size="sm" onClick={clearAll}>Clear filters</Button>}
            </div>
          )}

          {exchanges.length > 0 && (
            <ul className={`assistant-log ${log.loading ? 'is-loading' : ''}`} aria-busy={log.loading}>
              {exchanges.map((e) => {
                const badge = OUTCOME_BADGE[e.outcome] || { label: e.outcome || 'Unknown', tone: 'neutral' };
                return (
                  <li key={e.id} className="assistant-log__item">
                    <div className="assistant-log__meta">
                      <Badge tone={badge.tone}>{badge.label}</Badge>
                      <span>Asked by a {e.askedBy}</span>
                      <span title={formatDateTime(e.askedAt)}>{timeAgo(e.askedAt)}</span>
                    </div>
                    <p className="assistant-log__question">{e.question || '(question not found)'}</p>
                    <p className="assistant-log__answer">{e.answer}</p>
                    {e.citations.length > 0 && (
                      <ul className="assistant-log__sources" aria-label="Sources">
                        {e.citations.map((c, i) => <Source key={`${c.documentId}-${i}`} citation={c} />)}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {data && <Pagination pagination={data.pagination} onPageChange={setPage} itemLabel="answers" disabled={log.loading} />}
        </div>
      </section>
    </>
  );
}
