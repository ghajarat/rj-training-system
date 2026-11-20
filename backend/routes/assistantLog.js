// /api/assistant-log — FR20: review the AI Assistant's answers. Admin only.
//
// GET /api/assistant-log?outcome=&search=&documentId=&from=&to=&page=&pageSize=
//   outcome     all (default) | answered | not_found | refused
//   search      matches the question or the answer text
//   documentId  answers that cited this SOP
//   from,to     YYYY-MM-DD, both inclusive
//   → { summary: { total, answered, notFound, refused }, exchanges, pagination }
//
// Read-only. Reading chat text is audited (ASSISTANT_LOG_VIEWED) once per
// search — on page 1 — rather than on every page turn, so the audit log
// shows each look without filling up with paging.
const express = require('express');
const { authenticate, authorize } = require('../middleware/auth');
const audit = require('../services/audit');
const { listExchanges } = require('../services/assistantLog');

const router = express.Router();

router.use(authenticate, authorize('Admin'));

router.get('/', async (req, res) => {
  const result = await listExchanges(req.query);   // validates the filters first
  if (result.pagination.page === 1) {
    const { outcome, search, documentId, from, to } = req.query;
    await audit.record(null, {
      actorId: req.user.id,
      action: audit.ACTIONS.ASSISTANT_LOG_VIEWED,
      details: Object.fromEntries(Object.entries({ outcome, search, documentId, from, to })
        .filter(([, v]) => v !== undefined && v !== '')),
    });
  }
  res.json(result);
});

module.exports = router;
