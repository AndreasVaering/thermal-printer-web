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
  assert.throws(() => buildJob('chess'), /Ukendt/);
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
