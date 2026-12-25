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
