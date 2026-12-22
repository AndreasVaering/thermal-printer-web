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
  utf8Length,
  validHost,
} from './lib.js';

const STORE_KEY = 'thermal-printer-web.settings';
const NO_ANSWER_MS = 10000;  // no "queued" by then: the printer didn't get it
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

function busy() {
  for (const j of jobs.values()) if (!j.final) return true;
  return false;
}

function render() {
  const view = printerView(connection, status, { busy: busy(), error: connectionMessage });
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

function onResult(result) {
  const entry = jobs.get(result.id);
  if (!entry || entry.final) return;  // someone else's job
  const r = readResult(result);
  if (!r) return;
  if (!r.final) {
    updateEntry(entry, 'queued', r.text);
    return;
  }
  entry.final = true;
  clearTimeout(entry.timer);
  updateEntry(entry, r.ok ? 'printed' : 'failed', r.text);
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
  const entry = { job, li: addLogEntry(job), final: false, timer: 0 };
  jobs.set(job.id, entry);
  entry.timer = setTimeout(() => {
    if (entry.final || entry.li.dataset.state !== 'sent') return;
    entry.final = true;
    updateEntry(entry, 'failed', 'Intet svar. Er printeren tændt og på nettet?');
    render();
  }, NO_ANSWER_MS);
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
