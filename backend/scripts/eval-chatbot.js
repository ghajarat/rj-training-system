// Phase 10: chatbot accuracy eval (FR10, FR11, NFR18). Runs a fixed question
// set with known answers (eval/chatbot-questions.json) through the REAL
// answer pipeline and grades every reply.
//
//   npm run sop:samples        (once: load the three fictional sample SOPs)
//   npm run chat:eval          (needs OPENAI_API_KEY + ANTHROPIC_API_KEY)
//   npm run chat:eval -- --only pf-02,lv-03     (a few questions)
//
// With AI_FAKE=1 it runs offline, which only proves the script works: fake
// embeddings and the fake LLM say nothing about answer quality.
//
// For each in-scope question:
//   retrieval   a passage above the similarity floor contains the evidence
//               (so the model was shown the answer)
//   correct     outcome "answered" and every expected phrase is in the answer
//   cited       a citation points at the SOP that holds the answer
//   pass        correct AND cited
// For each out-of-scope question:
//   pass        NOT answered (not_found or refused); "answered" = a false answer
// Also: latency p50 / p95 against the 5 s target, and the similarity scores
// that show where RAG_MIN_SIMILARITY should sit.
//
// Results (with every answer, for the team to read) go to
// eval/results/chatbot-eval-<time>.json; that folder is not committed.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { answerQuestion } = require('../services/rag/answer');
const { retrieve, MIN_SIMILARITY } = require('../services/rag/retrieve');
const { embed, EMBEDDING_MODEL } = require('../services/ai/embeddings');
const { PROVIDER, MODEL } = require('../services/ai/llm');
const config = require('../config');
const { loadQuestions, readSop, contains, missingPhrases } = require('../eval/answerKey');

const RESULTS_DIR = path.join(__dirname, '..', 'eval', 'results');
const TARGET_MS = 5000;

const pct = (n, d) => (d ? Math.round((1000 * n) / d) / 10 : null);
const ratio = (n, d) => `${n}/${d} (${pct(n, d)}%)`;

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

function onlyIds() {
  const i = process.argv.indexOf('--only');
  return i > -1 ? new Set(process.argv[i + 1].split(',')) : null;
}

// The sample SOPs must be indexed with the embedding model in use, or every
// question would be "not found" and the eval would grade the setup, not the bot.
async function checkSamplesLoaded(titles) {
  const { rows } = await db.query(
    `SELECT doc_name FROM documents WHERE status = 'ready' AND embedding_model = $1`, [EMBEDDING_MODEL]);
  const ready = new Set(rows.map(r => r.doc_name.toLowerCase()));
  const missing = titles.filter(t => !ready.has(t.toLowerCase()));
  if (missing.length) {
    throw new Error(`These sample SOPs are not indexed with ${EMBEDDING_MODEL}: ${missing.join('; ')}. Run npm run sop:samples first.`);
  }
}

async function evalUser() {
  const { rows } = await db.query(
    `SELECT u.user_id, u.full_name FROM users u JOIN roles r ON r.role_id = u.role_id
      WHERE r.role_name = 'Trainee' AND u.is_active ORDER BY u.email LIMIT 1`);
  if (!rows[0]) throw new Error('No active trainee found. Run npm run db:seed first.');
  return { id: rows[0].user_id, role: 'Trainee', name: rows[0].full_name };
}

async function gradeOne(item, user) {
  // Retrieval is measured on its own: the pipeline does not return the
  // passages it did not use, and the floor calibration needs every score.
  const [vector] = await embed([item.q]);
  const { hits } = await retrieve(vector);
  const result = await answerQuestion({ question: item.q, history: [], user });
  const row = {
    id: item.id,
    q: item.q,
    outOfScope: !!item.outOfScope,
    kind: item.kind,
    outcome: result.outcome,
    reason: result.reason,
    answer: result.text,
    citations: result.citations.map(c => ({ title: c.title, section: c.section })),
    topSimilarity: hits[0] ? Number(hits[0].similarity.toFixed(4)) : 0,
    ms: result.timings.totalMs,
    timings: result.timings,
  };

  if (item.outOfScope) {
    row.pass = result.outcome !== 'answered';
    return row;
  }

  const { title } = readSop(item.doc);
  const holdsEvidence = h => h.title.toLowerCase() === title.toLowerCase() && contains(h.text, item.evidence);
  const evidenceHit = hits.find(holdsEvidence);
  row.doc = title;
  row.evidenceRank = evidenceHit ? hits.indexOf(evidenceHit) + 1 : null;     // 1 = top
  row.evidenceSimilarity = evidenceHit ? Number(evidenceHit.similarity.toFixed(4)) : null;
  row.retrievalHit = !!evidenceHit && evidenceHit.similarity >= MIN_SIMILARITY;
  row.missing = result.outcome === 'answered' ? missingPhrases(result.text, item.expect) : null;
  row.correct = result.outcome === 'answered' && row.missing.length === 0;
  row.cited = result.citations.some(c => c.title.toLowerCase() === title.toLowerCase());
  row.pass = row.correct && row.cited;
  return row;
}

function printRow(r) {
  const flag = r.pass ? 'PASS' : 'FAIL';
  const what = r.outOfScope
    ? `out of scope → ${r.outcome}`
    : `${r.outcome}${r.retrievalHit ? '' : ', evidence not retrieved'}${r.cited ? '' : ', wrong/no source'}`;
  console.log(`${flag}  ${r.id.padEnd(7)} ${r.topSimilarity.toFixed(3)}  ${String(r.ms).padStart(5)} ms  ${what}`);
  if (!r.pass) {
    if (r.missing?.length) console.log(`        missing: ${r.missing.join(', ')}`);
    console.log(`        → ${r.answer.replace(/\s+/g, ' ').slice(0, 160)}`);
  }
}

function summarise(results) {
  const inScope = results.filter(r => !r.outOfScope);
  const outScope = results.filter(r => r.outOfScope);
  const times = results.map(r => r.ms);
  // Out-of-scope questions stopped by the rule layer never reach retrieval in
  // the pipeline, but their similarity is still worth seeing for the floor.
  const inTop = inScope.map(r => r.evidenceSimilarity ?? 0);
  const outTop = outScope.map(r => r.topSimilarity);
  return {
    ranAt: new Date().toISOString(),
    llm: `${PROVIDER}/${MODEL}`,
    embeddingModel: EMBEDDING_MODEL,
    fakeAi: config.ai.fake,
    topK: config.rag.topK,
    minSimilarity: MIN_SIMILARITY,
    questions: { inScope: inScope.length, outOfScope: outScope.length },
    retrievalHitRate: pct(inScope.filter(r => r.retrievalHit).length, inScope.length),
    answerAccuracy: pct(inScope.filter(r => r.correct).length, inScope.length),
    citationAccuracy: pct(inScope.filter(r => r.cited).length, inScope.length),
    passRate: pct(inScope.filter(r => r.pass).length, inScope.length),
    wronglyNotFound: inScope.filter(r => r.outcome !== 'answered').length,
    correctRefusalRate: pct(outScope.filter(r => r.pass).length, outScope.length),
    falseAnswers: outScope.filter(r => !r.pass).map(r => r.id),
    latencyMs: { p50: percentile(times, 50), p95: percentile(times, 95), max: Math.max(...times) },
    overTarget: times.filter(ms => ms >= TARGET_MS).length,
    floor: {
      lowestEvidenceSimilarity: inTop.length ? Math.min(...inTop) : null,
      highestOutOfScopeSimilarity: outTop.length ? Math.max(...outTop) : null,
    },
  };
}

function printSummary(s, results) {
  const inScope = results.filter(r => !r.outOfScope);
  const outScope = results.filter(r => r.outOfScope);
  const count = key => inScope.filter(r => r[key]).length;
  console.log(`\nLLM ${s.llm} · embeddings ${s.embeddingModel} · top ${s.topK} · floor ${s.minSimilarity}${s.fakeAi ? ' · FAKE AI (quality not measured)' : ''}`);
  console.log(`Retrieval hit           ${ratio(count('retrievalHit'), inScope.length)}`);
  console.log(`Answer correct          ${ratio(count('correct'), inScope.length)}`);
  console.log(`Cited the right SOP     ${ratio(count('cited'), inScope.length)}`);
  console.log(`Pass (correct + cited)  ${ratio(count('pass'), inScope.length)}`);
  console.log(`Out of scope declined   ${ratio(outScope.filter(r => r.pass).length, outScope.length)}${s.falseAnswers.length ? `  false answers: ${s.falseAnswers.join(', ')}` : ''}`);
  console.log(`Latency p50 ${s.latencyMs.p50} ms · p95 ${s.latencyMs.p95} ms · max ${s.latencyMs.max} ms · ${s.overTarget} over ${TARGET_MS / 1000} s`);
  const { lowestEvidenceSimilarity: lo, highestOutOfScopeSimilarity: hi } = s.floor;
  if (lo !== null && hi !== null) {
    console.log(`Similarity: weakest evidence passage ${lo.toFixed(3)}, strongest out-of-scope match ${hi.toFixed(3)}.`);
    console.log(hi < lo
      ? `  A floor between ${hi.toFixed(3)} and ${lo.toFixed(3)} separates them (RAG_MIN_SIMILARITY).`
      : '  No floor separates them on its own; the prompt and the citation check do the rest.');
  }
}

async function main() {
  const only = onlyIds();
  const questions = loadQuestions().filter(q => !only || only.has(q.id));
  if (!questions.length) throw new Error('No questions selected.');
  const titles = [...new Set(questions.filter(q => q.doc).map(q => readSop(q.doc).title))];
  await checkSamplesLoaded(titles);
  const user = await evalUser();

  console.log(`Grading ${questions.length} questions…\n`);
  const results = [];
  for (const item of questions) {
    const row = await gradeOne(item, user);
    results.push(row);
    printRow(row);
  }

  const summary = summarise(results);
  printSummary(summary, results);

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const file = path.join(RESULTS_DIR, `chatbot-eval-${summary.ranAt.replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify({ summary, results }, null, 2));
  console.log(`\nSaved ${path.relative(process.cwd(), file)}`);
}

main()
  .catch((err) => {
    console.error('Chatbot eval failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => db.pool.end());
