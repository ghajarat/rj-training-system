// FR20: logs of chatbot interactions, for review and quality improvement.
//
// Every question and answer is already stored by the chatbot (chat_messages,
// with outcome and a snapshot of the cited sources, migration 004). This file
// only READS them, for the Admin "Assistant log" page. No schema change.
//
// One row = one exchange: a bot reply and the user question just before it
// in the same session.
//
// Privacy: the review is about answer quality, not about people. The asker
// is shown by role only, never by name or email. Feedback comments and chat
// text still never appear in reports (Phase 8); this page is the one place
// an admin can read chat text, and opening it is audited.
//
// Limitation: a user may delete a conversation (FR12), which removes its
// messages (ON DELETE CASCADE in GP1), so the log only holds conversations
// that still exist.
const db = require('../db');
const HttpError = require('../utils/httpError');
const {
  requireUuid, parsePagination, paginationDto, likePattern, isDate,
} = require('../utils/validate');

const OUTCOMES = ['answered', 'not_found', 'refused'];

// Turns the query string into SQL conditions. Shared by the list and the
// summary so both always describe the same set of exchanges, except that
// the summary ignores the outcome filter (it shows every outcome's count).
function buildFilters(q) {
  for (const key of ['from', 'to']) {
    if (q[key] !== undefined && q[key] !== '' && !isDate(q[key])) {
      throw new HttpError(400, 'VALIDATION', `"${key}" must be a date in the form YYYY-MM-DD.`);
    }
  }
  if (q.from && q.to && q.from > q.to) {
    throw new HttpError(400, 'VALIDATION', 'The start date must be on or before the end date.');
  }
  const outcome = q.outcome && q.outcome !== 'all' ? q.outcome : null;
  if (outcome && !OUTCOMES.includes(outcome)) {
    throw new HttpError(400, 'VALIDATION', 'Outcome must be all, answered, not_found or refused.');
  }
  const search = q.search === undefined ? '' : String(q.search).trim();
  if (search.length > 100) throw new HttpError(400, 'VALIDATION', 'Search text is too long.');
  const documentId = q.documentId ? requireUuid(q.documentId, 'document id') : null;

  const where = ["b.sender_role = 'bot'"];
  const params = [];
  const param = (value) => { params.push(value); return `$${params.length}`; };

  if (q.from) where.push(`b.created_at >= ${param(q.from)}::date`);
  if (q.to) where.push(`b.created_at < ${param(q.to)}::date + 1`);   // "to" is inclusive
  if (search) {
    const p = param(likePattern(search));
    where.push(`(question.message_text ILIKE ${p} OR b.message_text ILIKE ${p})`);
  }
  // Answers that cited this SOP (citations is a JSONB array of objects).
  if (documentId) where.push(`b.citations @> ${param(JSON.stringify([{ docId: documentId }]))}::jsonb`);

  return { where, params, param, outcome };
}

// The question is the newest user message before the reply in its session.
const FROM = `
  FROM chat_messages b
  JOIN chat_sessions s ON s.session_id = b.session_id
  JOIN users u ON u.user_id = s.user_id
  JOIN roles r ON r.role_id = u.role_id
  LEFT JOIN LATERAL (
    SELECT q.message_text FROM chat_messages q
     WHERE q.session_id = b.session_id AND q.sender_role = 'user' AND q.created_at < b.created_at
     ORDER BY q.created_at DESC LIMIT 1) question ON TRUE`;

function toExchangeDto(row) {
  return {
    id: row.message_id,
    askedAt: row.created_at,
    askedBy: row.role_name,               // role only, see the note at the top
    question: row.question,
    answer: row.answer,
    outcome: row.outcome,
    citations: (row.citations || []).map(c => ({
      documentId: c.docId,
      title: c.title,
      section: c.section ?? null,
      page: c.page ?? null,
    })),
  };
}

async function listExchanges(query) {
  const paging = parsePagination(query, { defaultSize: 20, maxSize: 50 });
  const { where, params, param, outcome } = buildFilters(query);

  const summary = await db.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE b.outcome = 'answered')::int  AS answered,
            COUNT(*) FILTER (WHERE b.outcome = 'not_found')::int AS not_found,
            COUNT(*) FILTER (WHERE b.outcome = 'refused')::int   AS refused
       ${FROM} WHERE ${where.join(' AND ')}`,
    params,
  );

  if (outcome) where.push(`b.outcome = ${param(outcome)}`);
  const count = await db.query(`SELECT COUNT(*)::int AS total ${FROM} WHERE ${where.join(' AND ')}`, params);
  const { rows } = await db.query(
    `SELECT b.message_id, b.created_at, b.message_text AS answer, b.outcome, b.citations,
            question.message_text AS question, r.role_name
       ${FROM} WHERE ${where.join(' AND ')}
      ORDER BY b.created_at DESC, b.message_id
      LIMIT ${param(paging.pageSize)} OFFSET ${param(paging.offset)}`,
    params,
  );

  const s = summary.rows[0];
  return {
    summary: { total: s.total, answered: s.answered, notFound: s.not_found, refused: s.refused },
    exchanges: rows.map(toExchangeDto),
    pagination: paginationDto(paging, count.rows[0].total),
  };
}

module.exports = { OUTCOMES, listExchanges };
