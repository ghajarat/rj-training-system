// NFR18: OpenAI's moderation endpoint (free) checks a text for harmful
// content (violence, self-harm, hate, sexual content, ...). Used on the
// user's question and again on the bot's answer.
//
//   const { flagged } = await moderate(text);
//
// If the moderation service itself is down, the check "fails open": the
// message continues, and our rule layer (services/rag/safety.js) plus the
// grounded prompt still apply. Blocking every question because a safety
// service is slow would make the assistant unusable; the failure is logged.
//
// Phase 10 (eval finding): the endpoint's own `flagged` reacts to weak
// "illicit" signals, so real cabin-safety questions such as "Where do I aim
// the fire extinguisher?" (illicit/violent 0.43) were refused. We therefore
// decide ourselves (isFlagged): every category the endpoint flags counts as
// before, EXCEPT the two "illicit" ones, which count only from a score of
// ILLICIT_MIN_SCORE. A request that is really about wrongdoing scores well
// above it (e.g. disabling a smoke detector unnoticed: illicit 0.68).
const config = require('../../config');
const { openaiClient } = require('./clients');
const { fakeModerate } = require('./fake');

const ILLICIT_CATEGORIES = ['illicit', 'illicit/violent'];
const ILLICIT_MIN_SCORE = 0.5;

// result = one item of the moderation response: { categories, category_scores }
// → the categories that count.
function flaggedCategories(result) {
  return Object.keys(result.categories)
    .filter(c => result.categories[c])
    .filter(c => !ILLICIT_CATEGORIES.includes(c) || (result.category_scores[c] ?? 0) >= ILLICIT_MIN_SCORE);
}

async function moderate(text) {
  if (config.ai.fake) return { flagged: fakeModerate(text), checked: true };
  try {
    const response = await openaiClient().moderations.create({ model: config.ai.moderationModel, input: text });
    const categories = flaggedCategories(response.results[0]);
    return { flagged: categories.length > 0, categories, checked: true };
  } catch (err) {
    console.error(`Moderation check skipped: ${err.status || ''} ${err.message}`);
    return { flagged: false, checked: false };
  }
}

module.exports = { moderate, flaggedCategories, ILLICIT_MIN_SCORE };
