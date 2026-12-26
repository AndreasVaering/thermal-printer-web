// The printer website: a sidebar of tools and pages, the selected page in the
// middle, and the printer itself on the right (status light, receipt, log of
// what you printed). Talks to the printer through the MQTT broker over a
// secure WebSocket. Logic lives in lib.js and tools.js (tested); views.js
// builds the pages; this file is the connection, the router and the printer.

import { connect } from '../vendor/mqtt.esm.js';
import {
  DEFAULTS,
  brokerUrl,
  buildJob,
  connectionError,
  describeJob,
  localDay,
  makeId,
  minuteOfDay,
  parseJson,
  printerView,
  readResult,
  settingsFromHash,
  statusLines,
  updateEndFromStatus,
  validHost,
} from './lib.js';
import { chatView } from './chat.js';
import { installView } from './install.js';
import { LANGUAGES, language, locale, onLanguageChange, setLanguage, startLanguage, t } from './i18n.js';
import { editorView, mineView, schedulesSection, userToolView } from './mine.js';
import { checkTool, drawRows, loadPreview, renderJob, renderTool } from './preview.js';
import { STANDARD_TOOLS, findTool } from './tools.js';
import {
  deviceView, h, integrationsView, plansView, settingsView, toolView,
} from './views.js';

startLanguage();  // before anything is drawn

const STORE_KEY = 'thermal-printer-web.settings';
const NO_ANSWER_MS = 10000;          // no "queued" by then: the printer didn't get it
const NO_ANSWER_UPDATE_MS = 30000;   // an update check first asks GitHub
const NO_ANSWER_NEWS_MS = 20000;     // news and documents are fetched before queuing
const QUIET_UPDATE_MS = 120000;      // no news from an install this long: say so
const MAX_LOG = 20;

const $ = (id) => document.getElementById(id);

// ---- Settings: localStorage when remembered, else only this tab -------------

function loadSettings() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(STORE_KEY) || sessionStorage.getItem(STORE_KEY) || '{}');
  } catch {
    saved = {};
  }
  return { ...DEFAULTS, ...saved, ...settingsFromHash(location.hash) };
}

function saveSettings(s) {
  const value = JSON.stringify(s);
  try {
    localStorage.removeItem(STORE_KEY);
    sessionStorage.removeItem(STORE_KEY);
    (s.remember ? localStorage : sessionStorage).setItem(STORE_KEY, value);
  } catch {
    /* private browsing: keep it in memory only */
  }
}

function forgetSettings() {
  try {
    localStorage.removeItem(STORE_KEY);
    sessionStorage.removeItem(STORE_KEY);
  } catch {
    /* nothing stored */
  }
}

// ---- State -------------------------------------------------------------------

let settings = loadSettings();
let client = null;
let connection = 'idle';
let connectionMessage = '';
let status = null;
let userTools = [];      // tool/1 definitions the printer keeps (<prefix>/tools)
let schedules = [];      // schedules the printer keeps (<prefix>/schedules)
let pendingTool = '';    // a tool just saved: open its page when the printer lists it
let missingTopics = [];  // topics the broker won't let the website read (old access rules)
const jobs = new Map();  // id -> { job, li, final, timer }
let view = null;         // the page in the middle

const topics = () => ({
  job: `${settings.prefix}/job`,
  result: `${settings.prefix}/result`,
  status: `${settings.prefix}/status`,
  tools: `${settings.prefix}/tools`,
  schedules: `${settings.prefix}/schedules`,
});

function busyUpdating(installOnly = false) {
  for (const j of jobs.values()) {
    if (!j.final && j.job.kind === 'update' && (!installOnly || j.job.action === 'install')) return true;
  }
  return false;
}

function busy() {
  const quiet = ['update', 'config', 'status', 'tool-save', 'tool-delete', 'schedule-save', 'schedule-delete'];
  for (const j of jobs.values()) if (!j.final && !quiet.includes(j.job.kind)) return true;
  return false;
}

const state = () => ({ connection, connectionMessage, status, updating: busyUpdating() });

// ---- The printer on the right ----------------------------------------------------

function render() {
  const v = printerView(connection, status, { busy: busy(), updating: busyUpdating(true), error: connectionMessage });
  $('led').dataset.led = v.led;
  $('top-led').dataset.led = v.led;
  $('state-title').textContent = v.title;
  $('top-state').textContent = v.title;
  $('state-detail').textContent = v.detail;
  document.title = view ? t('{page} · Printeren: {state}', { page: view.title, state: v.title }) : t('Printeren: {state}', { state: v.title });

  $('status-lines').replaceChildren(...statusLines(status).map(([label, value]) =>
    h('div', {}, h('dt', { text: label }), h('dd', { text: value }))));
  $('log-empty').hidden = jobs.size > 0;

  for (const button of document.querySelectorAll('[data-print]')) button.disabled = !v.canPrint;
  view?.update(state());
}

// A receipt line keeps how to write its texts, not the texts, so it can be
// written again in another language (receipt lines stayed Danish, 2026-12-26).
// `label` and the result can be a string (a name) or a function returning text.
const asText = (v) => (typeof v === 'function' ? v : () => v);

function paintEntry(li) {
  const e = li.entryTexts;
  li.querySelector('.when').textContent = e.when.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  li.querySelector('.what').textContent = e.label();
  li.querySelector('.result').textContent = e.result();
}

function addLogEntry(job, label = () => describeJob(job)) {
  const li = h('li', { class: 'new' },
    h('span', { class: 'when' }), h('span', { class: 'what' }), h('span', { class: 'result' }));
  li.entryTexts = { when: new Date(), label: asText(label), result: () => t('Sendt…') };
  paintEntry(li);
  li.dataset.state = 'sent';
  const log = $('log');
  log.prepend(li);  // newest nearest the slot, like paper coming out
  while (log.children.length > MAX_LOG) log.lastElementChild.remove();
  li.addEventListener('animationend', () => li.classList.remove('new'), { once: true });
  return li;
}

function updateEntry(entry, entryState, text) {
  entry.li.dataset.state = entryState;
  entry.li.entryTexts.result = asText(text);
  paintEntry(entry.li);
}

// ---- Connection --------------------------------------------------------------

function disconnect() {
  if (client) {
    client.removeAllListeners();
    client.end(true);
    client = null;
  }
}

function connectBroker() {
  disconnect();
  status = null;
  if (!validHost(settings.host) || !settings.user || !settings.password) {
    connection = 'idle';
    render();
    return false;
  }
  connection = 'connecting';
  connectionMessage = '';
  render();

  client = connect(brokerUrl(settings.host), {
    username: settings.user,
    password: settings.password,
    clientId: `web-${makeId()}`,
    clean: true,
    keepalive: 60,
    reconnectPeriod: 5000,
    connectTimeout: 10000,
  });

  client.on('connect', () => {
    connection = 'connected';
    connectionMessage = '';
    const tp = topics();
    client.subscribe([tp.status, tp.result, tp.tools, tp.schedules], { qos: 1 }, (err, granted) => {
      // status and result are needed; tools and schedules came later (firmware
      // 0.9), and a broker set up before then may not allow them yet.
      const refused = new Set((granted || []).filter((g) => g.qos > 2).map((g) => g.topic));
      if (err || refused.has(tp.status) || refused.has(tp.result)) {
        connection = 'error';
        connectionMessage = t('Login\'et må ikke læse printerens emner. Tjek reglerne i broker-konsollen.');
      }
      missingTopics = [tp.tools, tp.schedules].filter((topic) => refused.has(topic));
      render();
    });
    render();
  });

  client.on('message', (topic, payload) => {
    const tp = topics();
    const msg = parseJson(payload);
    if (!msg) return;
    if (topic === tp.status) {
      status = msg;
      followUpdates();
    } else if (topic === tp.result) {
      onResult(msg);
    } else if (topic === tp.tools) {
      userTools = Array.isArray(msg.tools) ? msg.tools.filter((x) => x && typeof x.id === 'string') : [];
      renderNav();
      const wanted = routeFromHash();
      if (pendingTool && userTools.some((x) => x.id === pendingTool)) {
        const id = pendingTool;
        pendingTool = '';
        go(`mine/${id}`);
      } else if (/^(mine|edit|chat)\/[a-z0-9-]+$/.test(wanted) && currentRoute !== wanted
        && userTools.some((x) => x.id === wanted.split('/')[1])) {
        show(wanted);  // opened by its address before the list had come
      } else {
        refreshUserToolPage();
      }
    } else if (topic === tp.schedules) {
      schedules = Array.isArray(msg.schedules) ? msg.schedules.filter((x) => x && typeof x.id === 'string') : [];
    }
    render();
  });

  client.on('reconnect', () => {
    if (connection !== 'error') connection = 'connecting';
    render();
  });

  client.on('error', (err) => {
    connection = 'error';
    connectionMessage = connectionError(err);
    // A wrong login won't get better by retrying every five seconds.
    if (/adgangskode/.test(connectionMessage)) {
      disconnect();
      go('settings');
      view?.message?.(connectionMessage);
    }
    render();
  });

  client.on('offline', () => {
    if (connection !== 'error') connection = 'connecting';
    render();
  });
  return true;
}

// Install requests that are still going: started? done according to status?
function followUpdates() {
  for (const entry of jobs.values()) {
    if (entry.final || entry.job.kind !== 'update' || entry.job.action !== 'install') continue;
    if (status && ['checking', 'downloading', 'verifying', 'restarting'].includes(status.update)) entry.started = true;
    const end = updateEndFromStatus(entry.started, entry.startVersion, status);
    if (end) {
      const snapshot = status, { started, startVersion } = entry;
      finish(entry, end, () => updateEndFromStatus(started, startVersion, snapshot)?.text ?? end.text);
    }
  }
}

// `again` writes the text again (in another language); by default the same text.
function finish(entry, r, again = () => r.text) {
  entry.final = true;
  clearTimeout(entry.timer);
  clearTimeout(entry.quiet);
  updateEntry(entry, r.ok ? 'printed' : 'failed', again);
}

function armQuiet(entry) {
  clearTimeout(entry.quiet);
  entry.quiet = setTimeout(() => {
    if (entry.final) return;
    updateEntry(entry, 'queued', () => t('Intet nyt i 2 min. Se printerens status, eller prøv igen.'));
    render();
  }, QUIET_UPDATE_MS);
}

function onResult(result) {
  // After an update the new firmware reports on its own, with no job id.
  if (result.kind === 'update' && !result.id && ['updated', 'rolled_back'].includes(result.problem)) {
    const job = { id: makeId(), kind: 'update', action: 'install' };
    const r = readResult(result);
    const entry = { job, li: addLogEntry(job, () => t('Firmware')), final: true, timer: 0 };
    jobs.set(job.id, entry);
    updateEntry(entry, r.ok ? 'printed' : 'failed', () => readResult(result).text);
    return;
  }
  // The morning paper the printer printed by itself (ids like morning-2026-12-25).
  if (typeof result.id === 'string' && result.id.startsWith('morning-') && !jobs.has(result.id)) {
    const r = readResult(result);
    if (!r?.final) return;
    const job = { id: result.id, kind: 'morning' };
    const entry = { job, li: addLogEntry(job, () => t('Morgenavis (planlagt)')), final: true, timer: 0 };
    jobs.set(job.id, entry);
    updateEntry(entry, r.ok ? 'printed' : 'failed', () => readResult(result).text);
    return;
  }
  const entry = jobs.get(result.id);
  if (!entry || entry.final) return;  // someone else's job
  const r = readResult(result);
  if (!r) return;
  if (entry.job.kind === 'update') {
    entry.started = true;
    armQuiet(entry);
  }
  if (!r.final) {
    updateEntry(entry, 'queued', () => readResult(result).text);
    return;
  }
  finish(entry, r, () => readResult(result).text);
}

// Sends a job. Returns '' when it went out, else why not (Danish). `label`
// names it on the receipt (a user-made tool's title).
function send(kind, fields = {}, label = undefined) {
  let job;
  try {
    job = buildJob(kind, fields);
  } catch (err) {
    return err.message;
  }
  if (!client || connection !== 'connected') return t('Ikke forbundet til printeren.');
  if (kind === 'status') {
    client.publish(topics().job, JSON.stringify(job), { qos: 1 });
    return '';
  }
  const entry = { job, li: addLogEntry(job, label ?? (() => describeJob(job))), final: false, timer: 0, quiet: 0, started: false,
    startVersion: status?.version ?? '' };
  jobs.set(job.id, entry);
  const wait = kind === 'update' ? NO_ANSWER_UPDATE_MS : ['news', 'doc', 'morning', 'tool'].includes(kind) ? NO_ANSWER_NEWS_MS
    : NO_ANSWER_MS;
  entry.timer = setTimeout(() => {
    if (entry.final || entry.li.dataset.state !== 'sent') return;
    entry.final = true;
    updateEntry(entry, 'failed', () => t('Intet svar. Er printeren tændt og på nettet?'));
    render();
  }, wait);
  client.publish(topics().job, JSON.stringify(job), { qos: 1 }, (err) => {
    if (err && !entry.final) {
      entry.final = true;
      clearTimeout(entry.timer);
      updateEntry(entry, 'failed', () => t('Kunne ikke sende. Prøv igen.'));
      render();
    }
  });
  render();
  return '';
}

// ---- The paper: preview of the tool's job, or the receipt -------------------------

let paperMode = 'receipt';   // 'preview' on tool pages until something is printed
let previewJob = null;       // { kind, fields } from the tool on screen
let previewKey = '';
let previewOk = true;        // false once the module failed to load
let previewExports = null;   // the loaded module, for the editor's synchronous check

function setPaper(mode) {
  const canPreview = previewOk && previewJob !== null;
  paperMode = mode === 'preview' && canPreview ? 'preview' : 'receipt';
  $('paper-tabs').hidden = !canPreview;
  $('preview').hidden = paperMode !== 'preview';
  $('receipt').hidden = paperMode !== 'receipt';
  $('tab-preview').setAttribute('aria-selected', String(paperMode === 'preview'));
  $('tab-receipt').setAttribute('aria-selected', String(paperMode === 'receipt'));
}

async function drawPreview() {
  const wanted = previewJob;
  if (!wanted) return;
  const e = await loadPreview();
  if (!e) {
    previewOk = false;
    setPaper('receipt');
    return;
  }
  previewExports = e;
  if (wanted !== previewJob) return;  // the page changed while loading
  const canvas = $('preview-canvas');
  const note = $('preview-note');
  const opts = { newsSources: status?.news_sources ?? '', morningParts: status?.morning_parts ?? '' };
  const now = new Date();
  let render;  // () => result, and a key for "nothing changed"
  let key;
  if (wanted.draft !== undefined) {  // the editor: a tool definition with its defaults
    if (wanted.draft === null) {
      canvas.hidden = true;
      note.textContent = t('Forhåndsvisningen kommer, når definitionen kan gemmes.');
      previewKey = '';
      return;
    }
    key = JSON.stringify(['draft', wanted.draft, opts, localDay(now), minuteOfDay(now)]);
    render = () => renderTool(e, wanted.draft, '', { ...opts, date: now });
  } else {
    let job;
    try {
      job = buildJob(wanted.kind, wanted.fields, 'preview');
    } catch (err) {
      previewKey = '';
      canvas.hidden = true;
      note.textContent = err.message;
      return;
    }
    if (job.kind === 'tool') {
      const def = userTools.find((x) => x.id === job.tool);
      if (!def) {
        canvas.hidden = true;
        note.textContent = t('Værktøjet findes ikke på printeren.');
        return;
      }
      const defText = JSON.stringify(def);
      key = JSON.stringify([defText, job.values, opts, localDay(now), minuteOfDay(now)]);
      render = () => renderTool(e, defText, JSON.stringify(job.values ?? {}), { ...opts, date: now });
    } else {
      key = JSON.stringify([job, opts, localDay(now), minuteOfDay(now)]);
      render = () => renderJob(e, job, { ...opts, date: now });
    }
  }
  if (key === previewKey) return;
  previewKey = key;
  const r = render();
  if (r.refused) {
    canvas.hidden = true;
    note.textContent = t('Printeren ville sige nej: {why}', { why: r.refused });
    return;
  }
  if (r.nothing) {
    canvas.hidden = true;
    note.textContent = t('Det her printer ikke noget.');
    return;
  }
  drawRows(canvas, r);
  canvas.hidden = false;
  note.textContent = '';
}

$('tab-preview').addEventListener('click', () => setPaper('preview'));
$('tab-receipt').addEventListener('click', () => setPaper('receipt'));

// ---- Pages -------------------------------------------------------------------------

const ctx = {
  send,
  preview(kind, fields, show = true) {
    previewJob = { kind, fields };
    if (show && paperMode !== 'preview') setPaper('preview');
    drawPreview();
  },
  printed() { setPaper('receipt'); },
  previewDraft(text) {
    previewJob = { draft: text };
    if (paperMode !== 'preview') setPaper('preview');
    drawPreview();
  },
  // '' if the printer would save the tool, its reason if not, null while the checker loads.
  checkTool(text) {
    if (!previewExports) {
      loadPreview().then((e) => { previewExports = e; view?.recheck?.(); });
      return null;
    }
    return checkTool(previewExports, text);
  },
  userTools: () => userTools,
  missingTopics: () => missingTopics,
  schedules: () => schedules,
  go: (route) => go(route),
  afterSave(id) { pendingTool = id; setPaper('receipt'); },
  async checkToolAsync(text) {
    const e = await loadPreview();
    if (!e) return '';  // no checker here: the printer checks it when it's saved
    previewExports = e;
    return checkTool(e, text);
  },
  openDraft(text) {
    go('new');
    view?.setDefinition?.(text);
  },
  status: () => status,
  settings: () => settings,
  forget() {
    forgetSettings();
    disconnect();
    settings = { ...DEFAULTS, host: settings.host, user: settings.user, prefix: settings.prefix };
    connection = 'idle';
    status = null;
    render();
  },
  connect(input) {
    const host = String(input.host || '').trim().replace(/^(wss?|mqtts?):\/\//, '').replace(/[:/].*$/, '');
    if (!validHost(host)) return t('Skriv broker-adressen uden https:// og port, fx xxxx.emqxsl.com.');
    if (!input.user.trim() || !input.password) return t('Udfyld brugernavn og adgangskode.');
    settings = {
      host,
      user: input.user.trim(),
      password: input.password,
      prefix: input.prefix.trim().replace(/\/+$/, '') || DEFAULTS.prefix,
      remember: input.remember,
    };
    saveSettings(settings);
    connectBroker();
    return '';
  },
};

function plansPage(query) {
  const v = plansView(ctx);
  const more = schedulesSection(ctx, { tool: query.get('tool') ?? '' });
  v.el.append(more.el);
  return {
    ...v,
    shown() { more.shown(); },
    update(st) { v.update(st); more.update(st); },
  };
}

const PAGES = {
  plans: (q) => plansPage(q),
  new: () => editorView(ctx),
  chat: () => chatView(ctx),
  device: () => deviceView(ctx),
  settings: () => settingsView(ctx),
  integrations: () => integrationsView(ctx),
  install: () => installView(),
  mine: () => mineView(ctx),
};

// "#/sudoku", "#/mine/indkob", "#/edit/indkob", "#/plans?tool=indkob"
function routeFromHash() {
  const m = /^#\/([a-z-]+(?:\/[a-z0-9-]+)?)(\?.*)?$/.exec(location.hash);
  return m ? m[1] + (m[2] ?? '') : '';
}

function go(route) {
  if (location.hash !== `#/${route}`) history.replaceState(null, '', `#/${route}`);
  show(route);
}

let currentRoute = '';

function show(full) {
  const [path, q = ''] = full.split('?');
  const query = new URLSearchParams(q);
  let [route, arg = ''] = path.split('/');
  const tool = findTool(route);
  if (route === 'chat' && arg && userTools.some((x) => x.id === arg)) {
    currentRoute = `chat/${arg}`;
    previewJob = null;
    previewKey = '';
    view = chatView(ctx, arg);
    $('view').replaceChildren(view.el);
    setPaper('receipt');
    view.shown?.();
    markNav();
    closeMenu();
    render();
    return;
  }
  const def = (route === 'mine' || route === 'edit') && arg ? userTools.find((x) => x.id === arg) : null;
  if ((route === 'mine' || route === 'edit') && arg && !def) {
    // Not (yet) on the printer's list: show the list; when the printer's
    // tools arrive, the tools handler opens the one asked for.
    route = 'mine';
    arg = '';
  }
  if (!tool && !PAGES[route] && !def) route = 'text';
  currentRoute = def ? `${route}/${arg}` : route;
  previewJob = null;
  previewKey = '';
  if (def) {
    shownDefinition = JSON.stringify(def);
    view = route === 'edit' ? editorView(ctx, def) : userToolView(def, ctx);
  }
  else view = tool ? toolView(tool, ctx) : PAGES[route](query);
  const main = $('view');
  main.replaceChildren(view.el);
  setPaper(tool ? 'preview' : 'receipt');
  view.shown?.();
  markNav();
  closeMenu();
  render();
}

window.addEventListener('hashchange', () => {
  const route = routeFromHash();
  if (route) show(route);
});

// ---- Sidebar ---------------------------------------------------------------------

function markNav() {
  for (const a of document.querySelectorAll('.sidebar a[data-route]')) {
    if (a.dataset.route === currentRoute) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

function renderToolNav() {
  $('nav-tools').replaceChildren(...STANDARD_TOOLS.map((x) =>
  h('li', {}, h('a', { href: `#/${x.id}`, 'data-route': x.id, text: t(x.title) }))));
}
renderToolNav();

function renderNav() {
  const items = [...userTools].sort((a, b) => a.title.localeCompare(b.title, locale()))
    .map((x) => h('li', {}, h('a', { href: `#/mine/${x.id}`, 'data-route': `mine/${x.id}`, text: x.title })));
  items.push(h('li', {}, h('a', { href: '#/new', 'data-route': 'new', class: 'nav-new', text: t('Nyt værktøj') })));
  items.push(h('li', {}, h('a', { href: '#/chat', 'data-route': 'chat', class: 'nav-claude', text: t('Lav med Claude') })));
  if (!userTools.length) items.unshift(h('li', {}, h('a', { href: '#/mine', 'data-route': 'mine', text: t('Om dine egne værktøjer') })));
  $('nav-mine').replaceChildren(...items);
  markNav();
}
renderNav();

// When the printer's list changes, a user tool's page is rebuilt with the new definition.
let shownDefinition = '';
function refreshUserToolPage() {
  const [route, arg] = currentRoute.split('/');
  if (route !== 'mine' || !arg) {
    if (route === 'mine' && !arg) view?.update(state());
    return;
  }
  const def = userTools.find((x) => x.id === arg);
  const text = JSON.stringify(def ?? null);
  if (text === shownDefinition) return;
  shownDefinition = text;
  if (!def) { go('mine'); return; }
  show(`mine/${arg}`);
}

const menuButton = $('menu-button');
function closeMenu() {
  document.body.classList.remove('menu-open');
  menuButton.setAttribute('aria-expanded', 'false');
  $('scrim').hidden = true;
}
menuButton.addEventListener('click', () => {
  const open = !document.body.classList.contains('menu-open');
  document.body.classList.toggle('menu-open', open);
  menuButton.setAttribute('aria-expanded', String(open));
  $('scrim').hidden = !open;
});
$('scrim').addEventListener('click', closeMenu);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

// ---- Language ----------------------------------------------------------------

// The page's fixed texts (index.html): data-i18n holds the Danish text, the
// element shows it in the chosen language; data-i18n-label does aria-label.
function translateStatic() {
  for (const el of document.querySelectorAll('[data-i18n]')) {
    el.dataset.i18n ||= el.textContent.trim();
    el.textContent = t(el.dataset.i18n);
  }
  for (const el of document.querySelectorAll('[data-i18n-label]')) {
    el.dataset.i18nLabel ||= el.getAttribute('aria-label');
    el.setAttribute('aria-label', t(el.dataset.i18nLabel));
  }
}

const langSelect = $('language');
langSelect.replaceChildren(...LANGUAGES.map((l) => h('option', { value: l.code, text: l.name, lang: l.code })));
langSelect.value = language();
langSelect.addEventListener('change', () => setLanguage(langSelect.value));
onLanguageChange(() => {
  langSelect.value = language();
  translateStatic();
  renderToolNav();
  renderNav();
  for (const li of $('log').children) if (li.entryTexts) paintEntry(li);
  render();  // the printer panel's status lines
  if (currentRoute) show(currentRoute);  // rebuilds the page; what's typed in a form starts over
});
translateStatic();

// ---- Start -------------------------------------------------------------------

const started = connectBroker();
const first = routeFromHash();
show(first || (started ? 'text' : 'settings'));
