// Phase 10: reads the chatbot eval question set and judges answers against
// it. Shared by scripts/eval-chatbot.js (the real run) and
// test/chatbotEval.test.js (checks the answer key itself, no API keys).
const fs = require('fs');
const path = require('path');

const QUESTIONS_FILE = path.join(__dirname, 'chatbot-questions.json');
const SOPS_DIR = path.join(__dirname, '..', 'samples', 'sops');

// Case, commas, hyphens and runs of spaces do not change the meaning of an
// answer: "1,500 psi" = "1500 psi", "Fire-fighting" = "fire fighting".
function normalise(text) {
  return String(text).toLowerCase().replace(/[,’']/g, '').replace(/[-–—]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

const contains = (text, phrase) => normalise(text).includes(normalise(phrase));

// expect: [ "phrase", ["alternative a", "alternative b"], ... ] — every entry
// must match; a list matches when any one alternative does.
function missingPhrases(text, expect) {
  return expect.filter(entry => ![].concat(entry).some(p => contains(text, p)))
    .map(entry => [].concat(entry).join(' / '));
}

function loadQuestions(file = QUESTIONS_FILE) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).questions;
}

// The SOP's title is its first line ("# Title"), the same rule the sample
// loader (scripts/ingest-sample-sops.js) uses for documents.doc_name.
function readSop(fileName) {
  const text = fs.readFileSync(path.join(SOPS_DIR, fileName), 'utf8');
  return { text, title: text.split('\n')[0].replace(/^#+\s*/, '').trim() };
}

module.exports = { QUESTIONS_FILE, normalise, contains, missingPhrases, loadQuestions, readSop };
