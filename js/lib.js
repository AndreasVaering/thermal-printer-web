// Pure logic for the printer website: building jobs, reading the printer's
// status and results, and what the page should show. No DOM, no network, so
// it runs under `node --test` (test/lib.test.mjs).
//
// Message formats: docs/mqtt.md in the firmware repo
// (AndreasVaering/ESP32-Thermal-Printer).

export const MAX_TEXT_BYTES = 2048;
export const MAX_NAME_BYTES = 24;
import { t } from './i18n.js';

export const LEVELS = ['easy', 'medium', 'hard'];
export const MAX_DOC_BYTES = 65536;
export const NEWS_SOURCES = ['dr', 'politiken', 'berlingske', 'bbc'];
export const MORNING_PUZZLES = ['sudoku', 'crossword', 'chess'];
// Settings the printer lets the website change (lib/Jobs/Morning in the firmware).
export const REMOTE_SETTINGS = ['morning-time', 'morning-parts', 'news-sources'];
export const TOOL_ID = /^[a-z0-9][a-z0-9-]{0,23}$/;
export const SCHEDULE_ID = /^[a-z0-9][a-z0-9-]{0,14}$/;
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const DAY_NAMES = { mon: 'man', tue: 'tir', wed: 'ons', thu: 'tor', fri: 'fre', sat: 'lør', sun: 'søn' };

// An id from a title: "Indkøbsseddel til Irma" -> "indkobsseddel-til-irma".
export function slugify(title, max = 24) {
  const s = String(title ?? '').toLowerCase()
    .replace(/æ/g, 'ae').replace(/ø/g, 'oe').replace(/å/g, 'aa')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s.slice(0, max).replace(/-+$/, '') || 'vaerktoej';
}

// "hver dag", "hverdage", "weekend", "man, ons og fre"
export function describeDays(days) {
  const list = days === 'daily' || days === undefined ? DAYS : days === 'weekdays' ? DAYS.slice(0, 5)
    : days === 'weekend' ? DAYS.slice(5) : DAYS.filter((d) => days.includes(d));
  if (list.length === 7) return t('hver dag');
  if (list.join() === DAYS.slice(0, 5).join()) return t('hverdage');
  if (list.join() === DAYS.slice(5).join()) return t('weekend');
  const words = list.map((d) => t(DAY_NAMES[d]));
  return joinWords(words);
}

// "a, b og c" in the page's language.
export function joinWords(words) {
  return words.length > 1 ? t('{a} og {b}', { a: words.slice(0, -1).join(', '), b: words.at(-1) }) : words[0] ?? '';
}

const encoder = new TextEncoder();

export function utf8Length(s) {
  return encoder.encode(s).length;
}

export function makeId() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 10);
}

// A tool definition from the editor's text. Throws with a Danish message.
export function parseToolText(text) {
  let tool;
  try {
    tool = JSON.parse(text);
  } catch (err) {
    throw new Error(t('Værktøjet er ikke gyldig JSON: {error}', { error: err.message }));
  }
  if (!tool || typeof tool !== 'object' || Array.isArray(tool)) throw new Error(t('Et værktøj er et JSON-objekt.'));
  return tool;
}

// The printer's day number (days since 1970-01-01 in local time) and minute
// of the day, as its clock gives them to the content code.
export function localDay(date = new Date()) {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
}

export function minuteOfDay(date = new Date()) {
  return date.getHours() * 60 + date.getMinutes();
}

export function randomSeed() {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0];
}

// A job message for <prefix>/job. Throws an Error with a Danish message the
// page can show when the input can't be printed.
export function buildJob(kind, fields = {}, id = makeId()) {
  if (kind === 'monster') {
    const name = (fields.name ?? '').trim();
    if (utf8Length(name) > MAX_NAME_BYTES) throw new Error(t('Navnet er for langt (højst 24 tegn).'));
    const job = name ? { id, kind, name } : { id, kind };
    // Which monster: the one in the preview prints (firmware 0.8+; older ones pick their own).
    if (Number.isInteger(fields.seed) && fields.seed >= 0 && fields.seed <= 0xffffffff) job.seed = fields.seed;
    return job;
  }
  if (kind === 'sudoku') {
    const level = fields.level ?? 'medium';
    if (!LEVELS.includes(level)) throw new Error(t('Vælg let, mellem eller svær.'));
    return { id, kind, level };
  }
  if (kind === 'text') {
    const text = (fields.text ?? '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
    if (text.length === 0) throw new Error(t('Skriv en besked først.'));
    if (utf8Length(text) > MAX_TEXT_BYTES) throw new Error(t('Beskeden er for lang.'));
    return { id, kind, text };
  }
  if (kind === 'chess') {
    const level = fields.level ?? 'medium';
    if (!LEVELS.includes(level)) throw new Error(t('Vælg let, mellem eller svær.'));
    return fields.source === 'lichess' ? { id, kind, level, source: 'lichess' } : { id, kind, level };
  }
  if (kind === 'crossword') {
    const level = fields.level ?? 'medium';
    if (!LEVELS.includes(level)) throw new Error(t('Vælg let, mellem eller svær.'));
    return { id, kind, level };
  }
  if (kind === 'quote') {
    return fields.lang === 'da' || fields.lang === 'en' ? { id, kind, lang: fields.lang } : { id, kind };
  }
  if (kind === 'news') {
    const sources = newsSourceList(fields.source);
    if (sources === null) throw new Error(t('Ukendt nyhedskilde.'));
    return sources.length ? { id, kind, source: sources.join(',') } : { id, kind };
  }
  if (kind === 'morning') return { id, kind };
  if (kind === 'config') {
    const key = String(fields.key ?? '');
    const value = String(fields.value ?? '').trim();
    if (!REMOTE_SETTINGS.includes(key)) throw new Error(t('Den indstilling kan ikke ændres herfra.'));
    if (key === 'morning-time' && !validMorningTime(value)) throw new Error(t('Skriv tiden som TT:MM, fx 07:00.'));
    if (key === 'morning-parts' && parseMorningParts(value) === null) {
      throw new Error(t('Vælg citat og nyheder frit, og højst én opgave.'));
    }
    if (key === 'news-sources') {
      const list = newsSourceList(value);
      if (!list || list.length === 0) throw new Error(t('Vælg mindst én nyhedskilde.'));
    }
    return { id, kind, key, value };
  }
  if (kind === 'doc') {
    let doc = fields.doc;
    if (typeof doc === 'string') {
      try {
        doc = JSON.parse(doc);
      } catch (err) {
        throw new Error(t('Dokumentet er ikke gyldig JSON: {error}', { error: err.message }));
      }
    }
    if (!doc || typeof doc !== 'object' || doc.v !== 1 || !Array.isArray(doc.blocks)) {
      throw new Error('Et dokument skal se sådan ud: {"v":1,"blocks":[...]}');
    }
    if (doc.blocks.length === 0) throw new Error(t('Dokumentet har ingen blokke.'));
    if (utf8Length(JSON.stringify(doc)) > MAX_DOC_BYTES) throw new Error(t('Dokumentet er for stort (højst 64 KB).'));
    return { id, kind, doc };
  }
  if (kind === 'tool') {
    if (!TOOL_ID.test(fields.tool ?? '')) throw new Error(t('Ukendt værktøj.'));
    const values = fields.values ?? {};
    return Object.keys(values).length ? { id, kind, tool: fields.tool, values } : { id, kind, tool: fields.tool };
  }
  if (kind === 'tool-save') {
    const tool = typeof fields.tool === 'string' ? parseToolText(fields.tool) : fields.tool;
    if (!tool || tool.tool !== 1 || !TOOL_ID.test(tool.id ?? '')) throw new Error(t('Værktøjet mangler "tool": 1 og et gyldigt "id".'));
    if (utf8Length(JSON.stringify(tool)) > 16384) throw new Error(t('Værktøjet er for stort (højst 16 KB).'));
    return { id, kind, tool };
  }
  if (kind === 'tool-delete') {
    if (!TOOL_ID.test(fields.tool ?? '')) throw new Error(t('Ukendt værktøj.'));
    return { id, kind, tool: fields.tool };
  }
  if (kind === 'schedule-save') {
    const sch = fields.schedule;
    if (!sch || sch.schedule !== 1 || !SCHEDULE_ID.test(sch.id ?? '')) throw new Error(t('Planen mangler et gyldigt id.'));
    if (!validMorningTime(sch.time) || sch.time === 'off') throw new Error(t('Skriv tiden som TT:MM, fx 07:00.'));
    if (Array.isArray(sch.days) && (sch.days.length === 0 || sch.days.some((d) => !DAYS.includes(d)))) {
      throw new Error(t('Vælg mindst én dag.'));
    }
    if (!sch.job || typeof sch.job.kind !== 'string') throw new Error(t('Planen mangler hvad der skal printes.'));
    return { id, kind, schedule: sch };
  }
  if (kind === 'schedule-delete') {
    if (!SCHEDULE_ID.test(fields.schedule ?? '')) throw new Error(t('Ukendt plan.'));
    return { id, kind, schedule: fields.schedule };
  }
  if (kind === 'update') return { id, kind, action: fields.action === 'install' ? 'install' : 'check' };
  if (kind === 'status') return { kind };
  throw new Error(t('Ukendt opgave: {kind}', { kind }));
}

const LEVEL_WORDS = { easy: 'let', medium: 'mellem', hard: 'svær' };
export const levelWord = (level) => (LEVEL_WORDS[level] ? t(LEVEL_WORDS[level]) : level);
export const NEWS_NAMES = { dr: 'DR', politiken: 'Politiken', berlingske: 'Berlingske', bbc: 'BBC' };
const SETTING_WORDS = { 'morning-time': 'Morgenavis, tid', 'morning-parts': 'Morgenavis, indhold', 'news-sources': 'Nyhedskilder' };

// News sources from "dr,bbc", "all" or an array: a list, [] for none (the
// printer's own setting), or null if one isn't known.
export function newsSourceList(value) {
  if (value === undefined || value === null || value === '') return [];
  const items = (Array.isArray(value) ? value : String(value).split(',')).map((v) => String(v).trim().toLowerCase())
    .filter(Boolean);
  if (items.includes('all')) return [...NEWS_SOURCES];
  if (items.some((v) => !NEWS_SOURCES.includes(v))) return null;
  return NEWS_SOURCES.filter((v) => items.includes(v));  // printer order, no repeats
}

export function validMorningTime(value) {
  if (value === 'off') return true;
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value));
  return Boolean(m) && Number(m[1]) < 24 && Number(m[2]) < 60;
}

// "quote,news,crossword" -> { quote, news, puzzle }, or null if the printer
// would refuse it (unknown part, or more than one puzzle).
export function parseMorningParts(value) {
  const parts = String(value ?? '').split(',').map((v) => v.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const out = { quote: false, news: false, puzzle: '' };
  for (const p of parts) {
    if (p === 'quote') out.quote = true;
    else if (p === 'news') out.news = true;
    else if (MORNING_PUZZLES.includes(p) && !out.puzzle) out.puzzle = p;
    else return null;
  }
  return out;
}

export function formatMorningParts({ quote, news, puzzle }) {
  return [quote && 'quote', news && 'news', MORNING_PUZZLES.includes(puzzle) && puzzle].filter(Boolean).join(',');
}

const PART_WORDS = { quote: 'citat', news: 'nyheder', sudoku: 'sudoku', crossword: 'krydsord', chess: 'skakopgave' };

// "citat, nyheder og krydsord"
export function describeMorningParts(value) {
  const p = parseMorningParts(value);
  if (!p) return '';
  const words = [p.quote && 'quote', p.news && 'news', p.puzzle].filter(Boolean).map((k) => t(PART_WORDS[k]));
  return joinWords(words);
}

// Short receipt-style description of a job, for the log.
export function describeJob(job) {
  if (job.kind === 'monster') return job.name ? t('Monster: {name}', { name: job.name }) : t('Monster');
  if (job.kind === 'sudoku') {
    return t('Sudoku, {level}', { level: levelWord(job.level) });
  }
  if (job.kind === 'chess') {
    if (job.source === 'lichess') return t('Skak, Lichess');
    return t('Skak, {level}', { level: levelWord(job.level) });
  }
  if (job.kind === 'crossword') return t('Krydsord, {level}', { level: levelWord(job.level) });
  if (job.kind === 'quote') return job.lang === 'en' ? t('Citat, engelsk') : job.lang === 'da' ? t('Citat, dansk') : t('Citat');
  if (job.kind === 'news') {
    return job.source ? t('Nyheder: {sources}', { sources: job.source.split(',').map((s) => NEWS_NAMES[s] ?? s).join(', ') }) : t('Nyheder');
  }
  if (job.kind === 'morning') return t('Morgenavis');
  if (job.kind === 'config') {
    let value = job.value;
    if (job.key === 'morning-parts') value = describeMorningParts(value) || value;
    if (job.key === 'news-sources') value = value.split(',').map((v) => NEWS_NAMES[v] ?? v).join(', ');
    if (job.key === 'morning-time' && value === 'off') value = t('fra');
    return `${SETTING_WORDS[job.key] ? t(SETTING_WORDS[job.key]) : job.key}: ${value}`;
  }
  if (job.kind === 'doc') {
    const title = job.doc?.blocks?.find((b) => b?.t === 'title')?.text;
    return title ? t('Dokument: {title}', { title: title.length > 16 ? `${title.slice(0, 15)}…` : title }) : t('Dokument');
  }
  if (job.kind === 'tool') return job.title ?? t('Værktøj: {tool}', { tool: job.tool });
  if (job.kind === 'tool-save') return t('Gem værktøj: {tool}', { tool: job.tool?.title ?? job.tool?.id ?? '' });
  if (job.kind === 'tool-delete') return t('Slet værktøj: {tool}', { tool: job.tool });
  if (job.kind === 'schedule-save') return t('Gem plan: {schedule}', { schedule: job.schedule?.title || job.schedule?.id });
  if (job.kind === 'schedule-delete') return t('Slet plan: {schedule}', { schedule: job.schedule });
  if (job.kind === 'update') return job.action === 'install' ? t('Opdater firmware') : t('Søg efter firmware');
  if (job.kind === 'text') {
    const first = job.text.split('\n')[0];
    return t('Besked: {text}', { text: first.length > 18 ? `${first.slice(0, 17)}…` : first });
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
  if (result.problem === 'queued') return { final: false, ok: true, text: t('I kø') };
  if (result.ok && result.problem === 'printed') return { final: true, ok: true, text: t('Printet') };
  if (result.ok && result.problem === 'saved') return { final: true, ok: true, text: t('Gemt') };
  // A refused tool, schedule or document says why in "detail" (English, from the printer's check).
  const text = result.problem === 'rejected' && result.message && result.detail
    ? `${t(result.message)} (${result.detail})` : t(result.message || result.detail || t('Kunne ikke printe.'));
  return { final: true, ok: false, text };
}

// Firmware updates report several steps (docs/mqtt.md): checking, downloading
// (with 25/50/75 %), restarting; or available / up_to_date for a check. After
// the restart the new firmware sends "updated" (or "rolled_back") on its own.
export function readUpdateResult(r) {
  const detail = typeof r.detail === 'string' ? r.detail : '';
  switch (r.problem) {
    case 'checking': return { final: false, ok: true, text: t('Søger…') };
    case 'downloading': return { final: false, ok: true, text: /%/.test(detail) ? t('Henter… {progress}', { progress: detail }) : t('Henter…') };
    case 'retrying': {
      const attempt = /forsøg (\d+) af (\d+)/.exec(detail);
      return {
        final: false,
        ok: true,
        text: attempt
          ? t('Henter igen, {attempt}', { attempt: t('forsøg {n} af {total}', { n: attempt[1], total: attempt[2] }) })
          : t('Henter igen…'),
      };
    }
    case 'restarting': return { final: true, ok: true, text: t('Installeret, genstarter') };
    case 'available': return { final: true, ok: true, text: t('Ny version: {version}', { version: detail }) };
    case 'up_to_date': return { final: true, ok: true, text: t('Har den nyeste') };
    case 'updated': return { final: true, ok: true, text: t('Opdateret til {version}', { version: detail }) };
    default: return { final: true, ok: false, text: t(r.message || detail || t('Opdateringen mislykkedes.')) };
  }
}

// What the firmware box on the page shows.
export function updateView(status) {
  if (!status || status.online !== true) return { text: '', canCheck: false, offer: '' };
  const running = String(status.version ?? '–');
  if (['downloading', 'verifying', 'restarting'].includes(status.update)) {
    const p = Number.isInteger(status.update_progress) && status.update_progress >= 0 ? ` ${status.update_progress} %` : '';
    const text = status.latest
      ? t('Printeren opdaterer fra {running} til {latest} …{progress}', { running, latest: status.latest, progress: p })
      : t('Printeren opdaterer fra {running} …{progress}', { running, progress: p });
    return { text, canCheck: false, offer: '' };
  }
  if (status.update_available && status.latest) {
    return { text: t('Printeren kører {running}. Version {latest} er klar.', { running, latest: status.latest }), canCheck: true, offer: status.latest };
  }
  const text = status.latest && status.latest === running
    ? t('Printeren kører {running}, den nyeste.', { running }) : t('Printeren kører {running}.', { running });
  return { text, canCheck: true, offer: '' };
}

// Results are lost while the printer's MQTT link is down, so an install is
// also followed through the retained status: once the update has started,
// a new version means it worked, and "idle" with update_error that it failed.
// Returns a final result, or null while it's still going (or not started).
export function updateEndFromStatus(started, startVersion, status) {
  if (!started || !status || status.online !== true) return null;
  if (status.version && startVersion && status.version !== startVersion) {
    return { final: true, ok: true, text: t('Opdateret til {version}', { version: status.version }) };
  }
  if (status.update === 'idle' && status.update_error) {
    return { final: true, ok: false, text: t('Opdateringen mislykkedes ({error})', { error: status.update_error }) };
  }
  return null;
}

export function signalWord(rssi) {
  if (typeof rssi !== 'number' || rssi === 0) return '–';
  if (rssi >= -60) return t('stærkt');
  if (rssi >= -72) return t('godt');
  if (rssi >= -82) return t('svagt');
  return t('meget svagt');
}

export function formatUptime(seconds) {
  if (typeof seconds !== 'number' || seconds < 0) return '–';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return t('{d} d {h} t', { d, h });
  if (h > 0) return t('{h} t {m} min', { h, m });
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
    [t('Printer'), t(PROBLEM_WORDS[status.printer] ?? 'fejl')],
    [t('Papir'), status.paper_low ? t('snart tomt') : 'ok'],
    [t('Printet'), String(status.printed ?? 0)],
    ['Wi-Fi', signalWord(status.rssi)],
    [t('Tændt i'), formatUptime(status.uptime_s)],
    ['Firmware', String(status.version ?? '–')],
  ];
}

// The printer light on the page: mirrors the board's LED colours.
//   connection: 'idle' | 'connecting' | 'connected' | 'error'
export function printerView(connection, status, { busy = false, updating = false, error = '' } = {}) {
  if (connection === 'idle') {
    return { led: 'off', title: t('Ikke forbundet'), detail: t('Udfyld Forbindelse i menuen.'), canPrint: false };
  }
  if (connection === 'error') {
    return { led: 'problem', title: t('Ingen forbindelse'), detail: error || t('Kunne ikke nå printeren.'), canPrint: false };
  }
  if (connection === 'connecting') {
    return { led: 'joining', title: t('Forbinder…'), detail: '', canPrint: false };
  }
  if (!status) {
    return { led: 'joining', title: t('Venter på printeren…'), detail: '', canPrint: false };
  }
  if (status.online !== true) {
    return { led: 'off', title: t('Printeren er offline'), detail: t('Den er slukket eller uden internet.'), canPrint: false };
  }
  if (updating || ['downloading', 'verifying', 'restarting'].includes(status.update)) {
    return { led: 'updating', title: t('Opdaterer firmware…'), detail: t('Printeren genstarter om lidt.'), canPrint: false };
  }
  if (status.printer && status.printer !== 'ok') {
    return { led: 'problem', title: t('Printeren kan ikke printe'), detail: t(status.printer_message || status.printer), canPrint: true };
  }
  if (busy || (status.queued ?? 0) > 0) {
    return { led: 'printing', title: t('Printer…'), detail: '', canPrint: true };
  }
  return { led: 'ready', title: t('Klar'), detail: status.paper_low ? t('Papiret er ved at slippe op.') : '', canPrint: true };
}

// Danish text for an MQTT connection error.
export function connectionError(err) {
  const msg = String(err?.message ?? err ?? '');
  if (/not authori[sz]ed|bad user ?name|password|code 4|code 5|135|134/i.test(msg)) {
    return t('Forkert brugernavn eller adgangskode.');
  }
  if (/getaddrinfo|ENOTFOUND|websocket|network|timeout/i.test(msg)) {
    return t('Kan ikke nå broker-adressen. Tjek adressen og internetforbindelsen.');
  }
  return msg || t('Ukendt fejl.');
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
