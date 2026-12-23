// The printer website: connects to the MQTT broker over a secure WebSocket,
// shows the printer's status, sends print jobs and follows their results.
// Logic lives in lib.js (tested); this file is the page and the connection.

import { connect } from '../vendor/mqtt.esm.js';
import {
  DEFAULTS,
  MAX_TEXT_BYTES,
  brokerUrl,
  buildJob,
  connectionError,
  describeJob,
  makeId,
  parseJson,
  printerView,
  readResult,
  settingsFromHash,
  statusLines,
  updateEndFromStatus,
  updateView,
  utf8Length,
  validHost,
} from './lib.js';

const STORE_KEY = 'thermal-printer-web.settings';
const NO_ANSWER_MS = 10000;  // no "queued" by then: the printer didn't get it
const NO_ANSWER_UPDATE_MS = 30000;  // an update check first asks GitHub
const QUIET_UPDATE_MS = 120000;     // no news from an install this long: say so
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
const jobs = new Map();  // id -> { job, li, final, timer }

const topics = () => ({
  job: `${settings.prefix}/job`,
  result: `${settings.prefix}/result`,
  status: `${settings.prefix}/status`,
});

// ---- Rendering ---------------------------------------------------------------

// An update request is out: any (to disable the buttons) or an install.
function busyUpdating(installOnly = false) {
  for (const j of jobs.values()) {
    if (!j.final && j.job.kind === 'update' && (!installOnly || j.job.action === 'install')) return true;
  }
  return false;
}

function busy() {
  for (const j of jobs.values()) if (!j.final && j.job.kind !== 'update') return true;
  return false;
}

function render() {
  const view = printerView(connection, status, { busy: busy(), updating: busyUpdating(true), error: connectionMessage });
  $('led').dataset.led = view.led;
  $('state-title').textContent = view.title;
  $('state-detail').textContent = view.detail;
  document.title = `Printeren: ${view.title}`;

  const dl = $('status-lines');
  dl.replaceChildren(...statusLines(status).map(([label, value]) => {
    const row = document.createElement('div');
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value;
    row.append(dt, dd);
    return row;
  }));

  for (const button of document.querySelectorAll('form.job button')) button.disabled = !view.canPrint;
  $('log-empty').hidden = jobs.size > 0;

  const fw = updateView(status);
  $('firmware').hidden = !fw.text;
  $('firmware-text').textContent = fw.text;
  $('install-update').hidden = !fw.offer;
  $('install-update').textContent = fw.offer ? `Opdater til ${fw.offer}` : 'Opdater printeren';
  $('install-update').disabled = !fw.canCheck || busyUpdating();
  $('check-update').disabled = !fw.canCheck || busyUpdating();
}

function timeNow() {
  return new Date().toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit' });
}

function addLogEntry(job) {
  const li = document.createElement('li');
  li.className = 'new';
  li.dataset.state = 'sent';
  const when = document.createElement('span');
  when.className = 'when';
  when.textContent = timeNow();
  const what = document.createElement('span');
  what.textContent = describeJob(job);
  const result = document.createElement('span');
  result.className = 'result';
  result.textContent = 'Sendt…';
  li.append(when, what, result);
  const log = $('log');
  log.prepend(li);  // newest nearest the slot, like paper coming out
  while (log.children.length > MAX_LOG) log.lastElementChild.remove();
  li.addEventListener('animationend', () => li.classList.remove('new'), { once: true });
  return li;
}

function updateEntry(entry, state, text) {
  entry.li.dataset.state = state;
  entry.li.querySelector('.result').textContent = text;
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
    openSettings();
    return;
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
    const t = topics();
    client.subscribe([t.status, t.result], { qos: 1 }, (err, granted) => {
      const refused = (granted || []).filter((g) => g.qos > 2);
      if (err || refused.length) {
        connection = 'error';
        connectionMessage = 'Login\'et må ikke læse printerens emner. Tjek reglerne i broker-konsollen.';
      }
      render();
    });
    render();
  });

  client.on('message', (topic, payload) => {
    const t = topics();
    const msg = parseJson(payload);
    if (!msg) return;
    if (topic === t.status) {
      status = msg;
      followUpdates();
    } else if (topic === t.result) {
      onResult(msg);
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
      openSettings(connectionMessage);
    }
    render();
  });

  client.on('offline', () => {
    if (connection !== 'error') connection = 'connecting';
    render();
  });
}

// Install requests that are still going: started? done according to status?
function followUpdates() {
  for (const entry of jobs.values()) {
    if (entry.final || entry.job.kind !== 'update' || entry.job.action !== 'install') continue;
    if (status && ['checking', 'downloading', 'verifying', 'restarting'].includes(status.update)) entry.started = true;
    const end = updateEndFromStatus(entry.started, entry.startVersion, status);
    if (end) finish(entry, end);
  }
}

function finish(entry, r) {
  entry.final = true;
  clearTimeout(entry.timer);
  clearTimeout(entry.quiet);
  updateEntry(entry, r.ok ? 'printed' : 'failed', r.text);
}

// An install that goes quiet for a while: say so, but keep listening.
function armQuiet(entry) {
  clearTimeout(entry.quiet);
  entry.quiet = setTimeout(() => {
    if (entry.final) return;
    updateEntry(entry, 'queued', 'Intet nyt i 2 min. Se printerens status, eller prøv igen.');
    render();
  }, QUIET_UPDATE_MS);
}

function onResult(result) {
  // After an update the new firmware reports on its own, with no job id.
  if (result.kind === 'update' && !result.id && ['updated', 'rolled_back'].includes(result.problem)) {
    const job = { id: makeId(), kind: 'update', action: 'install' };
    const r = readResult(result);
    const entry = { job, li: addLogEntry(job), final: true, timer: 0 };
    entry.li.querySelector('span:nth-child(2)').textContent = 'Firmware';
    jobs.set(job.id, entry);
    updateEntry(entry, r.ok ? 'printed' : 'failed', r.text);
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
    updateEntry(entry, 'queued', r.text);
    return;
  }
  finish(entry, r);
}

function send(kind, fields) {
  $('form-error').textContent = '';
  let job;
  try {
    job = buildJob(kind, fields);
  } catch (err) {
    $('form-error').textContent = err.message;
    return false;
  }
  if (!client || connection !== 'connected') {
    $('form-error').textContent = 'Ikke forbundet til printeren.';
    return false;
  }
  const entry = { job, li: addLogEntry(job), final: false, timer: 0, quiet: 0, started: false,
    startVersion: status?.version ?? '' };
  jobs.set(job.id, entry);
  entry.timer = setTimeout(() => {
    if (entry.final || entry.li.dataset.state !== 'sent') return;
    entry.final = true;
    updateEntry(entry, 'failed', 'Intet svar. Er printeren tændt og på nettet?');
    render();
  }, job.kind === 'update' ? NO_ANSWER_UPDATE_MS : NO_ANSWER_MS);
  client.publish(topics().job, JSON.stringify(job), { qos: 1 }, (err) => {
    if (err && !entry.final) {
      entry.final = true;
      clearTimeout(entry.timer);
      updateEntry(entry, 'failed', 'Kunne ikke sende. Prøv igen.');
      render();
    }
  });
  render();
  return true;
}

// ---- Forms -------------------------------------------------------------------

$('monster-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = e.target.elements.name.value;
  if (send('monster', { name })) e.target.reset();
});

$('sudoku-form').addEventListener('submit', (e) => {
  e.preventDefault();
  send('sudoku', { level: new FormData(e.target).get('level') });
});

$('chess-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const data = new FormData(e.target);
  send('chess', { level: data.get('level'), source: data.get('source') });
});

// Lichess has one daily puzzle: the level only applies to the built-in ones.
for (const radio of $('chess-form').elements.source) {
  radio.addEventListener('change', () => {
    $('chess-levels').disabled = $('chess-form').elements.source.value === 'lichess';
  });
}

$('check-update').addEventListener('click', () => send('update', { action: 'check' }));

$('install-update').addEventListener('click', () => {
  const version = updateView(status).offer;
  if (!version) return;
  const ok = window.confirm(`Printeren henter ${version}, installerer den og genstarter. `
    + 'Den er væk i omkring et minut. Går noget galt, starter den den gamle version igen.\n\nOpdater nu?');
  if (ok) send('update', { action: 'install' });
});

const textarea = $('message');
function updateCount() {
  const left = MAX_TEXT_BYTES - utf8Length(textarea.value);
  const count = $('text-count');
  count.textContent = left >= 0 ? `Plads til ${left} tegn mere` : `${-left} tegn for meget`;
  count.classList.toggle('over', left < 0);
}
textarea.addEventListener('input', updateCount);
updateCount();

$('text-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (send('text', { text: textarea.value })) {
    textarea.value = '';
    updateCount();
  }
});

// ---- Settings dialog -----------------------------------------------------------

const dialog = $('settings');
const form = $('settings-form');

function openSettings(message = '') {
  form.elements.host.value = settings.host;
  form.elements.user.value = settings.user;
  form.elements.password.value = settings.password;
  form.elements.prefix.value = settings.prefix;
  form.elements.remember.checked = settings.remember;
  $('settings-error').textContent = message;
  if (!dialog.open) dialog.showModal();
}

$('open-settings').addEventListener('click', () => openSettings());
$('close-settings').addEventListener('click', () => dialog.close());

form.addEventListener('submit', (e) => {
  const f = form.elements;
  const host = f.host.value.trim().replace(/^(wss?|mqtts?):\/\//, '').replace(/[:/].*$/, '');
  if (!validHost(host)) {
    e.preventDefault();
    $('settings-error').textContent = 'Skriv broker-adressen uden https:// og port, fx xxxx.emqxsl.com.';
    return;
  }
  settings = {
    host,
    user: f.user.value.trim(),
    password: f.password.value,
    prefix: f.prefix.value.trim().replace(/\/+$/, '') || DEFAULTS.prefix,
    remember: f.remember.checked,
  };
  saveSettings(settings);
  connectBroker();
});

$('forget').addEventListener('click', () => {
  forgetSettings();
  disconnect();
  settings = { ...DEFAULTS, host: settings.host };
  connection = 'idle';
  status = null;
  openSettings('Adgangskoden er glemt på denne enhed.');
  render();
});

// ---- Start -------------------------------------------------------------------

render();
connectBroker();
