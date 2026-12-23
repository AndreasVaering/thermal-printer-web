// Pure logic for the printer website: building jobs, reading the printer's
// status and results, and what the page should show. No DOM, no network, so
// it runs under `node --test` (test/lib.test.mjs).
//
// Message formats: docs/mqtt.md in the firmware repo
// (AndreasVaering/ESP32-Thermal-Printer).

export const MAX_TEXT_BYTES = 2048;
export const MAX_NAME_BYTES = 24;
export const LEVELS = ['easy', 'medium', 'hard'];

const encoder = new TextEncoder();

export function utf8Length(s) {
  return encoder.encode(s).length;
}

export function makeId() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 10);
}

// A job message for <prefix>/job. Throws an Error with a Danish message the
// page can show when the input can't be printed.
export function buildJob(kind, fields = {}, id = makeId()) {
  if (kind === 'monster') {
    const name = (fields.name ?? '').trim();
    if (utf8Length(name) > MAX_NAME_BYTES) throw new Error('Navnet er for langt (højst 24 tegn).');
    return name ? { id, kind, name } : { id, kind };
  }
  if (kind === 'sudoku') {
    const level = fields.level ?? 'medium';
    if (!LEVELS.includes(level)) throw new Error('Vælg let, mellem eller svær.');
    return { id, kind, level };
  }
  if (kind === 'text') {
    const text = (fields.text ?? '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
    if (text.length === 0) throw new Error('Skriv en besked først.');
    if (utf8Length(text) > MAX_TEXT_BYTES) throw new Error('Beskeden er for lang.');
    return { id, kind, text };
  }
  if (kind === 'chess') {
    const level = fields.level ?? 'medium';
    if (!LEVELS.includes(level)) throw new Error('Vælg let, mellem eller svær.');
    return fields.source === 'lichess' ? { id, kind, level, source: 'lichess' } : { id, kind, level };
  }
  if (kind === 'update') return { id, kind, action: fields.action === 'install' ? 'install' : 'check' };
  if (kind === 'status') return { kind };
  throw new Error(`Ukendt opgave: ${kind}`);
}

const LEVEL_WORDS = { easy: 'let', medium: 'mellem', hard: 'svær' };

// Short receipt-style description of a job, for the log.
export function describeJob(job) {
  if (job.kind === 'monster') return job.name ? `Monster: ${job.name}` : 'Monster';
  if (job.kind === 'sudoku') {
    return `Sudoku, ${LEVEL_WORDS[job.level] ?? job.level}`;
  }
  if (job.kind === 'chess') {
    if (job.source === 'lichess') return 'Skak, Lichess';
    return `Skak, ${LEVEL_WORDS[job.level] ?? job.level}`;
  }
  if (job.kind === 'update') return job.action === 'install' ? 'Opdater firmware' : 'Søg efter firmware';
  if (job.kind === 'text') {
    const first = job.text.split('\n')[0];
    return `Besked: ${first.length > 18 ? `${first.slice(0, 17)}…` : first}`;
  }
  return job.kind;
}

export function parseJson(payload) {
  try {
    const text = typeof payload === 'string' ? payload : new TextDecoder().decode(payload);
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

// What a result message means for the job it answers.
//   { final: false } while queued; { final: true, ok, text } when done.
export function readResult(result) {
  if (!result || typeof result !== 'object') return null;
  if (result.kind === 'update') return readUpdateResult(result);
  if (result.problem === 'queued') return { final: false, ok: true, text: 'I kø' };
  if (result.ok && result.problem === 'printed') return { final: true, ok: true, text: 'Printet' };
  const text = result.message || result.detail || 'Kunne ikke printe.';
  return { final: true, ok: false, text };
}

// Firmware updates report several steps (docs/mqtt.md): checking, downloading
// (with 25/50/75 %), restarting; or available / up_to_date for a check. After
// the restart the new firmware sends "updated" (or "rolled_back") on its own.
export function readUpdateResult(r) {
  const detail = typeof r.detail === 'string' ? r.detail : '';
  switch (r.problem) {
    case 'checking': return { final: false, ok: true, text: 'Søger…' };
    case 'downloading': return { final: false, ok: true, text: /%/.test(detail) ? `Henter… ${detail}` : 'Henter…' };
    case 'retrying': {
      const attempt = /forsøg \d+ af \d+/.exec(detail);
      return { final: false, ok: true, text: attempt ? `Henter igen, ${attempt[0]}` : 'Henter igen…' };
    }
    case 'restarting': return { final: true, ok: true, text: 'Installeret, genstarter' };
    case 'available': return { final: true, ok: true, text: `Ny version: ${detail}` };
    case 'up_to_date': return { final: true, ok: true, text: 'Har den nyeste' };
    case 'updated': return { final: true, ok: true, text: `Opdateret til ${detail}` };
    default: return { final: true, ok: false, text: r.message || detail || 'Opdateringen mislykkedes.' };
  }
}

// What the firmware box on the page shows.
export function updateView(status) {
  if (!status || status.online !== true) return { text: '', canCheck: false, offer: '' };
  const running = String(status.version ?? '–');
  if (['downloading', 'verifying', 'restarting'].includes(status.update)) {
    const p = Number.isInteger(status.update_progress) && status.update_progress >= 0 ? ` ${status.update_progress} %` : '';
    const to = status.latest ? ` til ${status.latest}` : '';
    return { text: `Printeren opdaterer fra ${running}${to} …${p}`, canCheck: false, offer: '' };
  }
  if (status.update_available && status.latest) {
    return { text: `Printeren kører ${running}. Version ${status.latest} er klar.`, canCheck: true, offer: status.latest };
  }
  const newest = status.latest && status.latest === running ? ', den nyeste' : '';
  return { text: `Printeren kører ${running}${newest}.`, canCheck: true, offer: '' };
}

// Results are lost while the printer's MQTT link is down, so an install is
// also followed through the retained status: once the update has started,
// a new version means it worked, and "idle" with update_error that it failed.
// Returns a final result, or null while it's still going (or not started).
export function updateEndFromStatus(started, startVersion, status) {
  if (!started || !status || status.online !== true) return null;
  if (status.version && startVersion && status.version !== startVersion) {
    return { final: true, ok: true, text: `Opdateret til ${status.version}` };
  }
  if (status.update === 'idle' && status.update_error) {
    return { final: true, ok: false, text: `Opdateringen mislykkedes (${status.update_error})` };
  }
  return null;
}

export function signalWord(rssi) {
  if (typeof rssi !== 'number' || rssi === 0) return '–';
  if (rssi >= -60) return 'stærkt';
  if (rssi >= -72) return 'godt';
  if (rssi >= -82) return 'svagt';
  return 'meget svagt';
}

export function formatUptime(seconds) {
  if (typeof seconds !== 'number' || seconds < 0) return '–';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d} d ${h} t`;
  if (h > 0) return `${h} t ${m} min`;
  return `${m} min`;
}

// Short words for the receipt; the header shows the printer's full message.
const PROBLEM_WORDS = {
  ok: 'klar',
  no_answer: 'svarer ikke',
  cover_open: 'låget åbent',
  paper_out: 'intet papir',
  error: 'fejl',
  offline: 'offline',
  stalled: 'gik i stå',
};

// Receipt lines for the printer's status: [label, value].
export function statusLines(status) {
  if (!status || status.online !== true) return [];
  return [
    ['Printer', PROBLEM_WORDS[status.printer] ?? 'fejl'],
    ['Papir', status.paper_low ? 'snart tomt' : 'ok'],
    ['Printet', String(status.printed ?? 0)],
    ['Wi-Fi', signalWord(status.rssi)],
    ['Tændt i', formatUptime(status.uptime_s)],
    ['Firmware', String(status.version ?? '–')],
  ];
}

// The printer light on the page: mirrors the board's LED colours.
//   connection: 'idle' | 'connecting' | 'connected' | 'error'
export function printerView(connection, status, { busy = false, updating = false, error = '' } = {}) {
  if (connection === 'idle') {
    return { led: 'off', title: 'Ikke forbundet', detail: 'Udfyld forbindelsen under Indstillinger.', canPrint: false };
  }
  if (connection === 'error') {
    return { led: 'problem', title: 'Ingen forbindelse', detail: error || 'Kunne ikke nå printeren.', canPrint: false };
  }
  if (connection === 'connecting') {
    return { led: 'joining', title: 'Forbinder…', detail: '', canPrint: false };
  }
  if (!status) {
    return { led: 'joining', title: 'Venter på printeren…', detail: '', canPrint: false };
  }
  if (status.online !== true) {
    return { led: 'off', title: 'Printeren er offline', detail: 'Den er slukket eller uden internet.', canPrint: false };
  }
  if (updating || ['downloading', 'verifying', 'restarting'].includes(status.update)) {
    return { led: 'updating', title: 'Opdaterer firmware…', detail: 'Printeren genstarter om lidt.', canPrint: false };
  }
  if (status.printer && status.printer !== 'ok') {
    return { led: 'problem', title: 'Printeren kan ikke printe', detail: status.printer_message || status.printer, canPrint: true };
  }
  if (busy || (status.queued ?? 0) > 0) {
    return { led: 'printing', title: 'Printer…', detail: '', canPrint: true };
  }
  return { led: 'ready', title: 'Klar', detail: status.paper_low ? 'Papiret er ved at slippe op.' : '', canPrint: true };
}

// Danish text for an MQTT connection error.
export function connectionError(err) {
  const msg = String(err?.message ?? err ?? '');
  if (/not authori[sz]ed|bad user ?name|password|code 4|code 5|135|134/i.test(msg)) {
    return 'Forkert brugernavn eller adgangskode.';
  }
  if (/getaddrinfo|ENOTFOUND|websocket|network|timeout/i.test(msg)) {
    return 'Kan ikke nå broker-adressen. Tjek adressen og internetforbindelsen.';
  }
  return msg || 'Ukendt fejl.';
}

// Settings from the page address: #host=…&user=…&prefix=… (never a password),
// so a bookmark can carry the broker address.
export function settingsFromHash(hash) {
  const params = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  const out = {};
  for (const key of ['host', 'user', 'prefix']) {
    const v = params.get(key);
    if (v) out[key] = v.trim();
  }
  return out;
}

export function validHost(host) {
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(String(host || ''));
}

export function brokerUrl(host) {
  return `wss://${host}:8084/mqtt`;
}

export const DEFAULTS = { host: '', user: 'web', password: '', prefix: 'thermal-printer', remember: true };
