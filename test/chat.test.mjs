// node --test test/
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MODELS, loadClaudeSettings, systemPrompt } from '../js/chat.js';

test('Claude is told the formats, the tools on the printer, and the tool being changed', () => {
  const specs = { tool: 'TOOL-SPEC tool/1', printdoc: 'PRINTDOC-SPEC' };
  const tools = [{ id: 'indkob', title: 'Indkøbsseddel' }];
  const editing = { tool: 1, id: 'indkob', title: 'Indkøbsseddel', job: { kind: 'quote' } };
  const p = systemPrompt(specs, { tools, editing });
  assert.match(p, /TOOL-SPEC tool\/1/);
  assert.match(p, /PRINTDOC-SPEC/);
  assert.match(p, /- indkob: Indkøbsseddel/);
  assert.match(p, /"id": "indkob"/);
  assert.match(p, /propose_tool/);
  assert.match(systemPrompt(specs), /\(none yet\)/);
  assert.doesNotMatch(systemPrompt(specs), /wants to change this tool/);
});

test('without storage the key is empty and the model has a default', () => {
  const s = loadClaudeSettings();  // no localStorage in Node: falls back
  assert.equal(s.key, '');
  assert.equal(s.model, MODELS[0].id);
  assert.ok(MODELS.every((m) => /^claude-[a-z]+-\d+-\d+$/.test(m.id)));
});
