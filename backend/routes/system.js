// Phase 8: System Health (Admin only).
//
//   GET /api/system/health   → { status, checkedAt, checks: { database, migrations,
//                                sopIndex, ai, sentiment, storage, accounts, server } }
//   GET /api/system/settings → Phase 12: the settings this installation runs
//                                with (Settings page, Admin), read-only
//
// Unlike the public GET /api/health (a one-line "the API is up" for
// monitoring), these show details about the installation, so they are for
// Admins only. Read-only; never return secrets.
const express = require('express');
const config = require('../config');
const { authenticate, authorize } = require('../middleware/auth');
const systemHealth = require('../services/systemHealth');
const llm = require('../services/ai/llm');
const { MIN_SIMILARITY } = require('../services/rag/retrieve');

const router = express.Router();

router.use(authenticate, authorize('Admin'));

router.get('/health', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await systemHealth.check());
});

// Values come from backend/.env (see .env.example). They are shown, not
// edited: changing them means editing .env and restarting the API, which
// keeps a record in deployment rather than a hidden switch in the app.
// API keys appear only as "set" / "not set".
router.get('/settings', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    session: {
      tokenLifetime: config.jwt.expiresIn,
    },
    signIn: {
      maxFailedAttempts: config.login.maxAttempts,
      lockMinutes: config.login.lockMinutes,
      setupLinkValidHours: config.setup.expiresHours,
    },
    uploads: {
      materialMaxMb: config.materials.maxMb,
      sopMaxMb: config.sops.maxMb,
    },
    assistant: {
      mode: config.ai.fake ? 'offline stand-in (AI_FAKE=1)' : 'live',
      llmProvider: llm.PROVIDER,
      llmModel: llm.MODEL,
      embeddingModel: config.ai.embeddingModel,
      passagesPerAnswer: config.rag.topK,
      minSimilarity: MIN_SIMILARITY,
      questionsPerMinute: config.chat.rateLimitPerMinute,
      openaiKeySet: Boolean(config.ai.openaiKey),
      anthropicKeySet: Boolean(config.ai.anthropicKey),
    },
  });
});

module.exports = router;
