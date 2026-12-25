// node --test test/  (loads the real vendor/printer-preview.wasm)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import { buildJob, localDay, minuteOfDay } from '../js/lib.js';
import { instantiatePreview, renderJob } from '../js/preview.js';
import { STANDARD_TOOLS, initialValues } from '../js/tools.js';

const wasm = fs.readFileSync(new URL('../vendor/printer-preview.wasm', import.meta.url));

test('day numbers are the printer\'s', () => {
  assert.equal(localDay(new Date(2026, 11, 23, 23, 59)), 20810);  // as in the firmware's previews
  assert.equal(localDay(new Date(1970, 0, 1, 0, 1)), 0);
  assert.equal(minuteOfDay(new Date(2026, 0, 1, 7, 5)), 425);
});

test('every standard tool previews from its starting values', async () => {
  const e = await instantiatePreview(wasm);
  const date = new Date(2026, 11, 23, 7, 5);
  for (const tool of STANDARD_TOOLS) {
    const values = initialValues(tool);
    if (tool.kind === 'text') values.text = 'Hej æøå';
    if (tool.seed) values.seed = 42;
    const r = renderJob(e, buildJob(tool.kind, values, 'p'), { date, newsSources: 'dr,bbc', morningParts: 'quote,news,sudoku' });
    assert.ok(r.height > 100, `${tool.id}: ${JSON.stringify(r).slice(0, 80)}`);
    assert.equal(r.rows.length, r.height * 48);
    assert.ok(r.rows.some((b) => b !== 0), `${tool.id} is blank`);
  }
});

test('the preview says when the printer would refuse, and is stable', async () => {
  const e = await instantiatePreview(wasm);
  assert.match(renderJob(e, { id: 'x', kind: 'sudoku', level: 'insane' }).refused, /easy, medium or hard/);
  assert.deepEqual(renderJob(e, { id: 'x', kind: 'status' }), { nothing: true });
  const a = renderJob(e, { id: 'x', kind: 'monster', seed: 7 });
  const b = renderJob(e, { id: 'y', kind: 'monster', seed: 7 });
  const c = renderJob(e, { id: 'z', kind: 'monster', seed: 8 });
  assert.deepEqual(a.rows, b.rows);
  assert.notDeepEqual(a.rows, c.rows);
});

test('user-made tools preview and check like on the printer', async () => {
  const { renderTool, checkTool } = await import('../js/preview.js');
  const e = await instantiatePreview(wasm);
  const tool = JSON.stringify({ tool: 1, id: 'indkob', title: 'Indkøb',
    fields: [{ name: 'items', type: 'list', label: 'Varer', default: ['Mælk'] }, { name: 'sudoku', type: 'toggle', label: 'S' }],
    job: { kind: 'doc', doc: { v: 1, blocks: [{ t: 'check', items: '{{items}}' }, { t: 'sudoku', if: 'sudoku' }] } } });
  assert.equal(checkTool(e, tool), '');
  assert.match(checkTool(e, '{"tool":1,"id":"x","title":"X","job":{"kind":"sudoku","level":"{{nope}}"}}'), /no field "nope"/);
  const short = renderTool(e, tool, '');
  const long = renderTool(e, tool, '{"items":["A","B","C"],"sudoku":true}');
  assert.ok(short.height > 0 && long.height > short.height + 400, `${short.height} ${long.height}`);
  assert.match(renderTool(e, tool, '{"items":5}').refused, /list of text/);
});
