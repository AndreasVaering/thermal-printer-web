// node --test test/
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildJob } from '../js/lib.js';
import { STANDARD_TOOLS, fieldDisabled, findTool, initialValues } from '../js/tools.js';

test('every standard tool builds a job the printer takes, from its starting values', () => {
  const ids = new Set();
  for (const tool of STANDARD_TOOLS) {
    assert.ok(!ids.has(tool.id), `duplicate id ${tool.id}`);
    ids.add(tool.id);
    assert.ok(tool.title && tool.summary && tool.button, `${tool.id} needs title, summary and button`);
    const values = initialValues(tool);
    if (tool.kind === 'text') values.text = 'Hej';
    const job = buildJob(tool.kind, values, 'x');
    assert.equal(job.kind, tool.kind);
    for (const f of tool.fields) {
      assert.ok(['text', 'textarea', 'json', 'choice', 'multi'].includes(f.type), `${tool.id}.${f.name} type`);
      if (f.options) assert.ok(f.options.length > 0);
    }
  }
});

test('starting values come from the printer when it says', () => {
  const news = findTool('news');
  assert.deepEqual(initialValues(news).source, ['dr', 'bbc']);
  assert.deepEqual(initialValues(news, { news_sources: 'politiken' }).source, ['politiken']);
  const morning = findTool('morning');
  assert.match(morning.note({ morning_parts: 'quote,news', morning_time: '06:30' }), /citat og nyheder.*06:30/);
  assert.match(morning.note({ morning_parts: 'quote', morning_time: 'off' }), /ikke af sig selv/);
});

test('the chess level is off for the Lichess puzzle', () => {
  const chess = findTool('chess');
  const level = chess.fields.find((f) => f.name === 'level');
  assert.equal(fieldDisabled(level, { source: 'builtin' }), false);
  assert.equal(fieldDisabled(level, { source: 'lichess' }), true);
});

test('a user-made tool becomes a form and a tool job', async () => {
  const { fromDefinition, presetDefinition } = await import('../js/tools.js');
  const def = {
    tool: 1, id: 'indkob', title: 'Indkøb',
    fields: [
      { name: 'items', type: 'list', label: 'Varer', default: ['Mælk'] },
      { name: 'store', type: 'choice', label: 'Butik', options: ['netto', { value: 'irma', label: 'Irma' }] },
      { name: 'n', type: 'number', label: 'Antal', min: 2, max: 5 },
      { name: 'big', type: 'toggle', label: 'Stor' },
    ],
    job: { kind: 'doc', doc: { v: 1, blocks: [{ t: 'check', items: '{{items}}' }] } },
  };
  const tool = fromDefinition(def);
  assert.equal(tool.kind, 'tool');
  assert.deepEqual(tool.fields[1].options, [{ value: 'netto', label: 'netto' }, { value: 'irma', label: 'Irma' }]);
  const values = initialValues(tool);
  assert.deepEqual(values, { items: ['Mælk'], store: 'netto', n: 2, big: false });  // as the printer's defaults
  assert.deepEqual(buildJob('tool', tool.wrap(values), 'x'),
    { id: 'x', kind: 'tool', tool: 'indkob', values: { items: ['Mælk'], store: 'netto', n: 2, big: false } });
  const preset = presetDefinition('svaer', 'Svær sudoku', 'sudoku', buildJob('sudoku', { level: 'hard' }, 'id1'));
  assert.deepEqual(preset, { tool: 1, id: 'svaer', title: 'Svær sudoku', summary: '', job: { kind: 'sudoku', level: 'hard' } });
});

test('tool and schedule jobs are checked before they go out', async () => {
  const { slugify, describeDays } = await import('../js/lib.js');
  assert.equal(slugify('Indkøbsseddel til Irma!'), 'indkoebsseddel-til-irma');
  assert.equal(slugify('  '), 'vaerktoej');
  assert.equal(slugify('En meget lang plan med mange ord', 15), 'en-meget-lang-p');
  assert.equal(describeDays(['mon', 'wed', 'fri']), 'man, ons og fre');
  assert.equal(describeDays('weekdays'), 'hverdage');
  assert.equal(describeDays(['sat', 'sun']), 'weekend');
  assert.throws(() => buildJob('tool', { tool: 'Bad Id' }), /Ukendt/);
  assert.throws(() => buildJob('tool-save', { tool: '{"tool":1,' }), /gyldig JSON/);
  assert.throws(() => buildJob('tool-save', { tool: { tool: 1, id: 'Æ' } }), /gyldigt "id"/);
  const s = { schedule: 1, id: 'fre', time: '16:00', days: ['fri'], job: { kind: 'quote' } };
  assert.deepEqual(buildJob('schedule-save', { schedule: s }, 'k'), { id: 'k', kind: 'schedule-save', schedule: s });
  assert.throws(() => buildJob('schedule-save', { schedule: { ...s, days: [] } }), /mindst én dag/);
  assert.throws(() => buildJob('schedule-save', { schedule: { ...s, time: '25:00' } }), /TT:MM/);
  assert.throws(() => buildJob('schedule-save', { schedule: { ...s, id: 'a-very-long-plan-id' } }), /gyldigt id/);
  assert.deepEqual(buildJob('schedule-delete', { schedule: 'fre' }, 'd'), { id: 'd', kind: 'schedule-delete', schedule: 'fre' });
});

test('the install button\'s manifest', async () => {
  const { installManifest } = await import('../js/install.js');
  const m = installManifest('v0.11.0');
  assert.equal(m.version, 'v0.11.0');
  assert.equal(m.builds.length, 1);
  assert.equal(m.builds[0].chipFamily, 'ESP32-S3');
  assert.deepEqual(m.builds[0].parts, [{ path: 'firmware.factory.bin', offset: 0 }]);
  assert.equal(m.new_install_prompt_erase, true);
  const { execFileSync } = await import('node:child_process');
  const out = JSON.parse(execFileSync('node', ['scripts/install-manifest.mjs', 'v0.11.0'], { encoding: 'utf8' }));
  assert.deepEqual(out, m);
  assert.throws(() => execFileSync('node', ['scripts/install-manifest.mjs', 'latest'], { stdio: 'pipe' }));
});
