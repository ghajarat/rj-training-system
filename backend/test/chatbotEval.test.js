// Phase 10: checks the chatbot eval's answer key (eval/chatbot-questions.json)
// before it is used to grade the chatbot. No database, no API keys.
//
// A wrong answer key would make a correct chatbot look wrong (or the other
// way round), so every expected passage and phrase must really be in the SOP.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadQuestions, readSop, contains, missingPhrases } = require('../eval/answerKey');

const questions = loadQuestions();
const inScope = questions.filter(q => !q.outOfScope);
const outOfScope = questions.filter(q => q.outOfScope);

test('answer key: ids are unique and every item is complete', () => {
  assert.equal(new Set(questions.map(q => q.id)).size, questions.length);
  for (const q of inScope) {
    assert.ok(q.q && q.doc && q.evidence && Array.isArray(q.expect) && q.expect.length, q.id);
  }
  for (const q of outOfScope) assert.ok(q.q && q.kind, q.id);
});

test('answer key: enough questions, covering every sample SOP', () => {
  const files = fs.readdirSync(path.join(__dirname, '..', 'samples', 'sops')).filter(f => f.endsWith('.txt'));
  for (const file of files) {
    assert.ok(inScope.filter(q => q.doc === file).length >= 8, `${file} has too few questions`);
  }
  assert.ok(inScope.length >= 30);
  assert.ok(outOfScope.length >= 10);
});

test('answer key: each evidence passage is in its SOP, and each expected phrase is reachable from it', () => {
  for (const q of inScope) {
    const { text } = readSop(q.doc);
    assert.ok(contains(text, q.evidence), `${q.id}: evidence not found in ${q.doc}`);
    assert.deepEqual(missingPhrases(text, q.expect), [], `${q.id}: expected phrase not in ${q.doc}`);
  }
});

test('answer key: matching ignores case, commas and hyphens; alternatives need only one', () => {
  assert.deepEqual(missingPhrases('At least 1,500 PSI.', ['1500 psi']), []);
  assert.deepEqual(missingPhrases('Check five seats', [['five', '5'], 'seats']), []);
  assert.deepEqual(missingPhrases('Tell the SCCM', ['SCCM', 'interphone']), ['interphone']);
  assert.ok(contains('wait for the fire-fighting team', 'fire fighting'));
});
