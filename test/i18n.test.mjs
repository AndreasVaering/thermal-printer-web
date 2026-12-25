import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

import { initialLanguage, language, setLanguage, t } from '../js/i18n.js';
import EN from '../js/lang/en.js';
import { buildJob, describeDays, describeJob, readResult, statusLines, updateView } from '../js/lib.js';
import { STANDARD_TOOLS, initialValues } from '../js/tools.js';

const PROPER_NAMES = new Set(['DR', 'Politiken', 'Berlingske', 'BBC', 'Lichess']);

// Every t('...') in the code, the fixed texts in index.html and the standard tools' texts.
function allTexts() {
  const texts = new Set();
  const unquote = (s) => s.replace(/\\'/g, "'").replace(/\\n/g, '\n').replace(/\\"/g, '"');
  for (const name of readdirSync('js').filter((f) => f.endsWith('.js'))) {
    const src = readFileSync(`js/${name}`, 'utf8');
    for (const m of src.matchAll(/(?<![\w.$])t\('((?:[^'\\\n]|\\.)*)'/g)) texts.add(unquote(m[1]));
  }
  const html = readFileSync('index.html', 'utf8');
  for (const m of html.matchAll(/data-i18n>([^<]+)</g)) texts.add(m[1].trim());
  for (const m of html.matchAll(/aria-label="([^"]+)" data-i18n-label/g)) texts.add(m[1]);
  for (const tool of STANDARD_TOOLS) {
    for (const s of [tool.title, tool.summary, tool.button, tool.seed?.button]) if (s) texts.add(s);
    for (const f of tool.fields) {
      for (const s of [f.label, f.hint, f.placeholder]) if (s) texts.add(s);
      for (const o of f.options ?? []) texts.add(o.label);
    }
  }
  return texts;
}

test('the starting language: chosen before, else the browser\'s, else English', () => {
  assert.equal(initialLanguage('da', ['en-US']), 'da');
  assert.equal(initialLanguage(null, ['da-DK', 'en']), 'da');
  assert.equal(initialLanguage(null, ['de-DE', 'en-GB']), 'en');
  assert.equal(initialLanguage(null, ['de-DE']), 'en');
  assert.equal(initialLanguage('xx', []), 'en');
});

test('every text on the page has an English version', () => {
  const missing = [...allTexts()].filter((s) => !PROPER_NAMES.has(s) && !(s in EN));
  assert.deepEqual(missing, []);
});

test('translations keep their placeholders', () => {
  const names = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
  for (const [da, en] of Object.entries(EN)) assert.equal(names(en), names(da), da);
});

test('Danish is the default, and t() fills in placeholders', () => {
  assert.equal(language(), 'da');
  assert.equal(t('Opdateret til {version}', { version: 'v1.2.0' }), 'Opdateret til v1.2.0');
  assert.equal(t('Ikke oversat {x}'), 'Ikke oversat {x}');
});

test('the page in English', () => {
  setLanguage('en', { save: false });
  try {
    assert.equal(describeDays(['mon', 'wed', 'fri']), 'Mon, Wed and Fri');
    assert.equal(describeDays('weekdays'), 'weekdays');
    assert.equal(describeJob({ kind: 'sudoku', level: 'hard' }), 'Sudoku, hard');
    assert.throws(() => buildJob('text', { text: '' }), /Write a message first/);
    assert.equal(readResult({ ok: true, problem: 'printed' }).text, 'Printed');
    // The printer's own (Danish) messages are translated too.
    assert.equal(readResult({ ok: false, problem: 'paper_out', message: 'Der er ikke mere papir – sæt en ny rulle i.' }).text,
      'There is no more paper – put in a new roll.');
    assert.equal(readResult({ kind: 'update', problem: 'retrying', detail: 'forsøg 2 af 3' }).text,
      'Downloading again, attempt 2 of 3');
    assert.equal(updateView({ online: true, version: 'v1.0.0', latest: 'v1.0.0' }).text, 'The printer runs v1.0.0, the newest.');
    assert.deepEqual(statusLines({ online: true, printer: 'cover_open', uptime_s: 3700 })[0], ['Printer', 'cover open']);
    const doc = STANDARD_TOOLS.find((x) => x.id === 'doc');
    assert.match(initialValues(doc).doc, /"Shopping"/);
  } finally {
    setLanguage('da', { save: false });
  }
  assert.equal(describeDays(['mon', 'wed', 'fri']), 'man, ons og fre');
});
