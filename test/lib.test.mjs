// node --test test/
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  brokerUrl,
  buildJob,
  connectionError,
  describeJob,
  formatUptime,
  makeId,
  parseJson,
  printerView,
  readResult,
  settingsFromHash,
  signalWord,
  statusLines,
  updateEndFromStatus,
  updateView,
  utf8Length,
  validHost,
} from '../js/lib.js';

const ready = {
  online: true, version: '78b8e7c', printer: 'ok', printer_message: 'Printeren er klar.', paper_low: false,
  queued: 0, printed: 3, jobs_done: 3, rssi: -69, uptime_s: 3720,
};

test('jobs match the firmware format', () => {
  assert.deepEqual(buildJob('monster', { name: ' Ida ' }, 'a1'), { id: 'a1', kind: 'monster', name: 'Ida' });
  assert.deepEqual(buildJob('monster', { name: '' }, 'a2'), { id: 'a2', kind: 'monster' });
  assert.deepEqual(buildJob('sudoku', { level: 'hard' }, 'a3'), { id: 'a3', kind: 'sudoku', level: 'hard' });
  assert.deepEqual(buildJob('sudoku', {}, 'a4'), { id: 'a4', kind: 'sudoku', level: 'medium' });
  assert.deepEqual(buildJob('text', { text: 'Hej\r\nmormor  \n' }, 'a5'), { id: 'a5', kind: 'text', text: 'Hej\nmormor' });
  assert.deepEqual(buildJob('status'), { kind: 'status' });
});

test('jobs the printer would refuse are caught first', () => {
  assert.throws(() => buildJob('monster', { name: 'abcdefghijklmnopqrstuvwxy' }), /for langt/);
  assert.doesNotThrow(() => buildJob('monster', { name: 'abcdefghijklmnopqrstuvwx' }));
  assert.throws(() => buildJob('monster', { name: 'Østergåård-Sørensen-Bæk' }), /for langt/);  // æøå are 2 bytes
  assert.throws(() => buildJob('sudoku', { level: 'insane' }), /let, mellem eller svær/);
  assert.throws(() => buildJob('text', { text: '   ' }), /Skriv en besked/);
  assert.throws(() => buildJob('text', { text: 'x'.repeat(2049) }), /for lang/);
  assert.doesNotThrow(() => buildJob('text', { text: 'x'.repeat(2048) }));
  assert.throws(() => buildJob('crossword'), /Ukendt/);
});

test('ids are short and different', () => {
  const ids = new Set(Array.from({ length: 200 }, makeId));
  assert.equal(ids.size, 200);
  for (const id of ids) assert.ok(id.length >= 6 && id.length <= 31, id);
});

test('utf8Length counts bytes like the firmware', () => {
  assert.equal(utf8Length('abc'), 3);
  assert.equal(utf8Length('æøå'), 6);
  assert.equal(utf8Length('😀'), 4);
});

test('describeJob for the log', () => {
  assert.equal(describeJob({ kind: 'monster', name: 'Ida' }), 'Monster: Ida');
  assert.equal(describeJob({ kind: 'monster' }), 'Monster');
  assert.equal(describeJob({ kind: 'sudoku', level: 'easy' }), 'Sudoku, let');
  assert.equal(describeJob({ kind: 'text', text: 'Hej\nmed dig' }), 'Besked: Hej');
  assert.equal(describeJob({ kind: 'text', text: 'En meget lang første linje her' }), 'Besked: En meget lang før…');
});

test('results from the printer', () => {
  assert.deepEqual(readResult({ id: 'a', ok: true, problem: 'queued' }), { final: false, ok: true, text: 'I kø' });
  assert.deepEqual(readResult({ id: 'a', ok: true, problem: 'printed', message: 'Printet!' }),
    { final: true, ok: true, text: 'Printet' });
  assert.deepEqual(readResult({ ok: false, problem: 'paper_out', message: 'Der er ikke mere papir.' }),
    { final: true, ok: false, text: 'Der er ikke mere papir.' });
  assert.equal(readResult({ ok: false, problem: 'busy', detail: 'queue full' }).text, 'queue full');
  assert.equal(readResult(null), null);
});

test('parseJson is safe with bad payloads', () => {
  assert.deepEqual(parseJson('{"online":false}'), { online: false });
  assert.deepEqual(parseJson(new TextEncoder().encode('{"a":1}')), { a: 1 });
  assert.equal(parseJson('nope'), null);
  assert.equal(parseJson('42'), null);
});

test('status as receipt lines', () => {
  const lines = Object.fromEntries(statusLines(ready));
  assert.equal(lines.Printer, 'klar');
  assert.equal(lines.Papir, 'ok');
  assert.equal(lines['Wi-Fi'], 'godt');
  assert.equal(lines['Tændt i'], '1 t 2 min');
  assert.equal(Object.fromEntries(statusLines({ ...ready, printer: 'paper_out', printer_message: 'Ikke mere papir' })).Printer,
    'intet papir');
  assert.equal(Object.fromEntries(statusLines({ ...ready, printer: 'something_new' })).Printer, 'fejl');
  assert.deepEqual(statusLines({ online: false }), []);
  assert.equal(signalWord(-50), 'stærkt');
  assert.equal(signalWord(-90), 'meget svagt');
  assert.equal(formatUptime(2 * 86400 + 3 * 3600), '2 d 3 t');
});

test('printer light follows the firmware LED', () => {
  assert.equal(printerView('idle', null).led, 'off');
  assert.equal(printerView('connecting', null).led, 'joining');
  assert.equal(printerView('connected', null).led, 'joining');
  assert.equal(printerView('error', null, { error: 'x' }).detail, 'x');
  const off = printerView('connected', { online: false });
  assert.equal(off.led, 'off');
  assert.equal(off.canPrint, false);
  assert.equal(printerView('connected', ready).led, 'ready');
  assert.equal(printerView('connected', ready).canPrint, true);
  assert.equal(printerView('connected', ready, { busy: true }).led, 'printing');
  assert.equal(printerView('connected', { ...ready, queued: 1 }).led, 'printing');
  const bad = printerView('connected', { ...ready, printer: 'cover_open', printer_message: 'Låget er åbent' });
  assert.equal(bad.led, 'problem');
  assert.equal(bad.detail, 'Låget er åbent');
});

test('connection errors in Danish', () => {
  assert.match(connectionError(new Error('Connection refused: Not authorized')), /adgangskode/);
  assert.match(connectionError(new Error('connack timeout')), /broker-adressen/);
});

test('settings from the page address, never a password', () => {
  assert.deepEqual(settingsFromHash('#host=abc.emqxsl.com&user=web&password=x&prefix=tp'),
    { host: 'abc.emqxsl.com', user: 'web', prefix: 'tp' });
  assert.deepEqual(settingsFromHash(''), {});
  assert.ok(validHost('yf014e6d.aka.eu-central-1.emqxsl.com'));
  assert.ok(!validHost('wss://abc.com'));
  assert.ok(!validHost('localhost'));
  assert.equal(brokerUrl('abc.example.com'), 'wss://abc.example.com:8084/mqtt');
});

test('chess and update jobs match the firmware format', () => {
  assert.deepEqual(buildJob('chess', { level: 'easy', source: 'builtin' }, 'c1'), { id: 'c1', kind: 'chess', level: 'easy' });
  assert.deepEqual(buildJob('chess', { level: null, source: 'lichess' }, 'c2'),
    { id: 'c2', kind: 'chess', level: 'medium', source: 'lichess' });
  assert.throws(() => buildJob('chess', { level: 'gm' }), /let, mellem eller svær/);
  assert.deepEqual(buildJob('update', {}, 'u1'), { id: 'u1', kind: 'update', action: 'check' });
  assert.deepEqual(buildJob('update', { action: 'install' }, 'u2'), { id: 'u2', kind: 'update', action: 'install' });
  assert.deepEqual(buildJob('update', { action: 'downgrade' }, 'u3'), { id: 'u3', kind: 'update', action: 'check' });
  assert.equal(describeJob({ kind: 'chess', level: 'hard' }), 'Skak, svær');
  assert.equal(describeJob({ kind: 'chess', level: 'medium', source: 'lichess' }), 'Skak, Lichess');
  assert.equal(describeJob({ kind: 'update', action: 'install' }), 'Opdater firmware');
});

test('update results step through to a final answer', () => {
  const r = (problem, detail = '', ok = true, message = '') => readResult({ id: 'u', kind: 'update', ok, problem, message, detail });
  assert.deepEqual(r('checking'), { final: false, ok: true, text: 'Søger…' });
  assert.deepEqual(r('downloading', 'v0.3.1'), { final: false, ok: true, text: 'Henter…' });
  assert.deepEqual(r('downloading', '50 %'), { final: false, ok: true, text: 'Henter… 50 %' });
  assert.equal(r('restarting', 'v0.3.1').final, true);
  assert.equal(r('available', 'v0.3.1').text, 'Ny version: v0.3.1');
  assert.equal(r('up_to_date', 'v0.3.0').text, 'Har den nyeste');
  assert.equal(r('updated', 'v0.3.1').text, 'Opdateret til v0.3.1');
  const bad = r('bad_signature', 'bad signature', false, 'Den nye firmware er ikke signeret med printerens nøgle – den installeres ikke.');
  assert.equal(bad.ok, false);
  assert.match(bad.text, /ikke signeret/);
});

test('the firmware box offers newer releases only', () => {
  assert.equal(updateView(null).text, '');
  assert.deepEqual(updateView({ ...ready, version: 'v0.3.0', latest: 'v0.3.0', update_available: false, update: 'idle' }),
    { text: 'Printeren kører v0.3.0, den nyeste.', canCheck: true, offer: '' });
  assert.deepEqual(updateView({ ...ready, version: 'v0.3.0', latest: 'v0.4.0', update_available: true, update: 'idle' }),
    { text: 'Printeren kører v0.3.0. Version v0.4.0 er klar.', canCheck: true, offer: 'v0.4.0' });
  assert.equal(updateView({ ...ready, version: 'v0.3.0', update: 'downloading' }).canCheck, false);
  // Old firmware without the update fields: just the version.
  assert.deepEqual(updateView(ready), { text: 'Printeren kører 78b8e7c.', canCheck: true, offer: '' });
  assert.equal(printerView('connected', ready, { updating: true }).led, 'updating');
  const v = printerView('connected', { ...ready, update: 'downloading' });
  assert.equal(v.led, 'updating');
  assert.equal(v.canPrint, false);
});

test('retries and the status tell how an install ended', () => {
  assert.deepEqual(readResult({ id: 'u', kind: 'update', ok: true, problem: 'retrying', detail: 'forsøg 2 af 3 (HTTP 500 from github.com (hop 1))' }),
    { final: false, ok: true, text: 'Henter igen, forsøg 2 af 3' });
  const st = { ...ready, version: 'v0.3.4', update: 'downloading', update_progress: 40, latest: 'v0.3.5' };
  assert.equal(updateView(st).text, 'Printeren opdaterer fra v0.3.4 til v0.3.5 … 40 %');
  // Not started yet: never conclude anything from an old status.
  assert.equal(updateEndFromStatus(false, 'v0.3.4', { ...st, update: 'idle', update_error: 'x' }), null);
  assert.equal(updateEndFromStatus(true, 'v0.3.4', st), null);  // still going
  assert.deepEqual(updateEndFromStatus(true, 'v0.3.4', { ...st, version: 'v0.3.5', update: 'idle', update_progress: -1 }),
    { final: true, ok: true, text: 'Opdateret til v0.3.5' });
  assert.deepEqual(updateEndFromStatus(true, 'v0.3.4', { ...st, update: 'idle', update_progress: -1, update_error: 'download_failed: too slow' }),
    { final: true, ok: false, text: 'Opdateringen mislykkedes (download_failed: too slow)' });
  assert.equal(updateEndFromStatus(true, 'v0.3.4', { online: false }), null);  // restarting
});
