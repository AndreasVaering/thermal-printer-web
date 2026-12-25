// The pages in the middle of the site: a tool's form, the schedules, the
// printer's details, the connection and so on. Each view returns its element
// and an update(state) that refreshes what depends on the printer, without
// touching what the user has typed.

import {
  randomSeed,
  NEWS_NAMES,
  NEWS_SOURCES,
  describeMorningParts,
  formatMorningParts,
  formatUptime,
  parseMorningParts,
  signalWord,
  updateView,
  utf8Length,
} from './lib.js';
import { t } from './i18n.js';
import { fieldDisabled, initialValues } from './tools.js';

// ---- Small DOM helpers ---------------------------------------------------------

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key in el && key !== 'list') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

let uid = 0;
const nextId = (base) => `${base}-${++uid}`;

function pageHead(title, summary) {
  return h('header', { class: 'view-head' }, h('h1', { text: title }), summary ? h('p', { class: 'lede', text: summary }) : null);
}

function errorLine() {
  return h('p', { class: 'form-error', role: 'alert' });
}

// ---- Form fields -----------------------------------------------------------------

function choiceField(field, value, onChange, type = 'radio') {
  const name = nextId(field.name);
  const selected = type === 'radio' ? [value] : value;
  const fs = h('fieldset', { class: 'choices' }, h('legend', { text: t(field.label) }));
  const row = h('div', { class: 'choice-row' });
  for (const opt of field.options) {
    row.append(h('label', { class: 'choice' },
      h('input', { type, name, value: opt.value, checked: selected.includes(opt.value), onchange: onChange }),
      h('span', { text: t(opt.label) })));
  }
  fs.append(row);
  if (field.hint) fs.append(h('p', { class: 'hint', text: t(field.hint) }));
  return fs;
}

function readChoice(fs, type) {
  const inputs = [...fs.querySelectorAll('input')];
  if (type === 'radio') return inputs.find((i) => i.checked)?.value ?? '';
  return inputs.filter((i) => i.checked).map((i) => i.value);
}

function textField(field, value, onChange) {
  const id = nextId(field.name);
  const wrap = h('div', { class: 'field' }, h('label', { for: id, text: t(field.label) }));
  let input;
  if (field.type === 'text') {
    input = h('input', { id, value, autocomplete: 'off', placeholder: field.placeholder ? t(field.placeholder) : '', oninput: onChange });
  } else if (field.type === 'number') {
    input = h('input', { id, type: 'number', step: 1, value: String(value ?? ''), min: field.min, max: field.max,
      inputMode: 'numeric', class: 'number', oninput: onChange });
  } else if (field.type === 'list') {
    input = h('textarea', { id, rows: Math.max(4, (value?.length ?? 0) + 1), spellcheck: true, oninput: onChange,
      class: 'paper-input list', placeholder: field.placeholder ? t(field.placeholder) : t('Én pr. linje') });
    input.value = Array.isArray(value) ? value.join('\n') : value ?? '';
  } else {
    input = h('textarea', {
      id, rows: field.rows ?? 4, spellcheck: field.type !== 'json', oninput: onChange,
      class: field.type === 'json' ? 'code' : 'paper-input',
    });
    input.value = value;
  }
  wrap.append(input);
  if (field.type === 'list') wrap.append(h('p', { class: 'hint', text: t('Én pr. linje.') }));
  const note = h('p', { class: 'count', 'aria-live': 'polite' });
  wrap.append(note);
  if (field.hint) wrap.append(h('p', { class: 'hint', text: t(field.hint) }));
  const refresh = () => {
    note.classList.remove('over');
    if (field.type === 'json') {
      if (!input.value.trim()) { note.textContent = ''; return; }
      try {
        JSON.parse(input.value);
        note.textContent = t('Gyldig JSON, {kb} KB', { kb: Math.ceil(utf8Length(input.value) / 1024) });
      } catch (err) {
        note.textContent = t('Ikke gyldig JSON endnu: {error}', { error: err.message });
        note.classList.add('over');
      }
    } else if (field.maxBytes && field.type === 'textarea') {
      const left = field.maxBytes - utf8Length(input.value);
      note.textContent = left >= 0 ? t('Plads til {n} tegn mere', { n: left }) : t('{n} tegn for meget', { n: -left });
      note.classList.toggle('over', left < 0);
    }
  };
  input.addEventListener('input', refresh);
  refresh();
  return { wrap, input, refresh };
}

function listValue(text) {
  return text.split('\n').map((l) => l.trim()).filter(Boolean);
}

// ---- A tool --------------------------------------------------------------------

// embedded: no print button; the caller reads values() (for the editor and
// the schedule form) and gets the preview as usual.
export function toolView(tool, ctx, { embedded = false } = {}) {
  const values = initialValues(tool, ctx.status());
  let seed = randomSeed();  // tools with a "seed": the preview's random choices are the printed ones
  let lastStatus = null;
  const touched = new Set();  // fields the user changed: status won't overwrite them
  const controls = new Map();  // name -> { el, read(), write(v) }
  const error = errorLine();
  const note = h('p', { class: 'note' });
  const button = h('button', { type: 'submit', class: 'print', text: t(tool.button), 'data-print': '' });

  const form = h('form', { class: 'tool-form', novalidate: true });
  const sync = () => {
    for (const f of tool.fields) {
      const c = controls.get(f.name);
      c.el.disabled = fieldDisabled(f, values);
      c.el.classList.toggle('is-off', c.el.disabled);
    }
  };

  const currentFields = () => {
    const fields = {};
    for (const f of tool.fields) {
      if (!fieldDisabled(f, values) && values[f.name] !== undefined && !Number.isNaN(values[f.name])) {
        fields[f.name] = values[f.name];
      }
    }
    if (tool.seed) fields.seed = seed;
    return tool.wrap ? tool.wrap(fields) : fields;
  };
  // show: bring the preview forward (a change by the user), or only keep it current.
  const preview = (show = true) => ctx.preview?.(tool.kind, currentFields(), show);

  for (const field of tool.fields) {
    const changed = (name) => () => {
      touched.add(name);
      values[name] = controls.get(name).read();
      sync();
      preview();
    };
    if (field.type === 'toggle') {
      const box = h('input', { type: 'checkbox', checked: Boolean(values[field.name]), onchange: changed(field.name) });
      const fs = h('div', { class: 'field' }, h('label', { class: 'choice' }, box, h('span', { text: t(field.label) })),
        field.hint ? h('p', { class: 'hint', text: t(field.hint) }) : null);
      controls.set(field.name, { el: fs, read: () => box.checked, write: (v) => { box.checked = Boolean(v); } });
      form.append(fs);
    } else if (field.type === 'choice' || field.type === 'multi') {
      const type = field.type === 'choice' ? 'radio' : 'checkbox';
      const fs = choiceField(field, values[field.name], changed(field.name), type);
      controls.set(field.name, {
        el: fs,
        read: () => readChoice(fs, type),
        write: (v) => {
          const list = type === 'radio' ? [v] : v;
          for (const i of fs.querySelectorAll('input')) i.checked = list.includes(i.value);
        },
      });
      form.append(fs);
    } else {
      const tf = textField(field, values[field.name], changed(field.name));
      const read = field.type === 'list' ? () => listValue(tf.input.value)
        : field.type === 'number' ? () => (tf.input.value === '' ? undefined : Number.parseInt(tf.input.value, 10))
          : () => tf.input.value;
      controls.set(field.name, {
        el: tf.input,
        read,
        write: (v) => { tf.input.value = Array.isArray(v) ? v.join('\n') : v ?? ''; tf.refresh(); },
      });
      form.append(tf.wrap);
    }
  }
  sync();
  const reroll = tool.seed ? h('button', { type: 'button', class: 'quiet', text: t(tool.seed.button), onclick: () => {
    seed = randomSeed();
    preview();
  } }) : null;
  const actionRow = embedded ? (reroll ? h('div', { class: 'actions' }, reroll) : null)
    : h('div', { class: 'actions' }, button, reroll);
  form.append(...[note, error, actionRow].filter(Boolean));

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    error.textContent = '';
    for (const f of tool.fields) values[f.name] = controls.get(f.name).read();
    if (embedded) return;
    const err = ctx.send(tool.kind, currentFields(), tool.user ? tool.title : undefined);
    if (err) {
      error.textContent = err;
      return;
    }
    for (const f of tool.fields) {
      if (!f.clearAfter) continue;
      values[f.name] = '';
      controls.get(f.name).write('');
      touched.delete(f.name);
    }
    if (tool.seed) seed = randomSeed();  // the next one is a new monster
    ctx.printed?.();  // show the receipt; the next change shows the preview again
    preview(false);
  });

  const el = embedded ? h('div', { class: 'embedded-tool' }, form)
    : h('section', { class: 'view tool' }, pageHead(t(tool.title), t(tool.summary)), form);
  return {
    el,
    title: t(tool.title),
    values: () => {
      for (const f of tool.fields) values[f.name] = controls.get(f.name).read();
      return currentFields();
    },
    shown() { preview(); },
    update(state) {
      note.textContent = tool.note?.(state.status) ?? '';
      note.hidden = !note.textContent;
      // Starting values that come from the printer, until the user changes them.
      for (const f of tool.fields) {
        const v = f.fromStatus?.(state.status);
        if (v && !touched.has(f.name)) {
          values[f.name] = v;
          controls.get(f.name).write(v);
        }
      }
      if (state.status !== lastStatus) {  // the printer's settings can change the preview
        lastStatus = state.status;
        preview(false);
      }
    },
  };
}

// ---- Schedules: the morning paper ---------------------------------------------------

export function plansView(ctx) {
  const error = errorLine();
  const saved = h('p', { class: 'note', 'aria-live': 'polite' });
  let dirty = false;    // edited and not saved: the printer's status won't overwrite it
  let pending = null;  // saved values the printer's status doesn't show yet
  const markDirty = () => { dirty = true; saved.textContent = ''; };

  const daily = h('input', { type: 'checkbox', onchange: () => { time.disabled = !daily.checked; markDirty(); } });
  const time = h('input', { type: 'time', value: '07:00', class: 'time', oninput: markDirty });
  const quote = h('input', { type: 'checkbox', onchange: markDirty });
  const news = h('input', { type: 'checkbox', onchange: markDirty });
  const puzzleName = nextId('puzzle');
  const puzzles = [['', t('Ingen')], ['sudoku', t('Sudoku')], ['crossword', t('Krydsord')], ['chess', t('Skakopgave')]]
    .map(([value, label]) => h('label', { class: 'choice' },
      h('input', { type: 'radio', name: puzzleName, value, onchange: markDirty }), h('span', { text: label })));
  const sources = NEWS_SOURCES.map((value) => h('label', { class: 'choice' },
    h('input', { type: 'checkbox', value, onchange: markDirty }), h('span', { text: NEWS_NAMES[value] })));

  const fill = (status) => {
    const mt = status?.morning_time;
    daily.checked = Boolean(mt && mt !== 'off');
    if (daily.checked) time.value = mt.padStart(5, '0');
    time.disabled = !daily.checked;
    const p = parseMorningParts(status?.morning_parts ?? 'quote,news,crossword') ?? { quote: true, news: true, puzzle: '' };
    quote.checked = p.quote;
    news.checked = p.news;
    for (const l of puzzles) l.firstChild.checked = l.firstChild.value === p.puzzle;
    const src = (status?.news_sources ?? 'dr,bbc').split(',');
    for (const l of sources) l.firstChild.checked = src.includes(l.firstChild.value);
  };

  const button = h('button', { type: 'submit', class: 'print', text: t('Gem planen'), 'data-print': '' });
  const form = h('form', { class: 'tool-form', novalidate: true },
    h('fieldset', { class: 'choices' }, h('legend', { text: t('Hvornår') }),
      h('div', { class: 'choice-row' },
        h('label', { class: 'choice' }, daily, h('span', { text: t('Print hver dag kl.') })), time)),
    h('fieldset', { class: 'choices' }, h('legend', { text: t('Indhold') }),
      h('div', { class: 'choice-row' },
        h('label', { class: 'choice' }, quote, h('span', { text: t('Citat') })),
        h('label', { class: 'choice' }, news, h('span', { text: t('Nyheder') })))),
    h('fieldset', { class: 'choices' }, h('legend', { text: t('Opgave') }), h('div', { class: 'choice-row' }, puzzles),
      h('p', { class: 'hint', text: t('Én opgave om dagen, i den sværhed der passer til ugedagen.') })),
    h('fieldset', { class: 'choices' }, h('legend', { text: t('Nyhedskilder') }), h('div', { class: 'choice-row' }, sources),
      h('p', { class: 'hint', text: t('Gælder også Nyheder-værktøjet, når der ikke er valgt kilder.') })),
    saved, error, h('div', { class: 'actions' }, button));

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    error.textContent = '';
    const status = ctx.status();
    const wanted = {
      'morning-time': daily.checked ? time.value : 'off',
      'morning-parts': formatMorningParts({
        quote: quote.checked, news: news.checked,
        puzzle: puzzles.find((l) => l.firstChild.checked)?.firstChild.value ?? '',
      }),
      'news-sources': sources.filter((l) => l.firstChild.checked).map((l) => l.firstChild.value).join(','),
    };
    if (!wanted['morning-parts']) { error.textContent = t('Vælg mindst én ting til morgenavisen.'); return; }
    if (!wanted['news-sources']) { error.textContent = t('Vælg mindst én nyhedskilde.'); return; }
    const current = { 'morning-time': status?.morning_time, 'morning-parts': status?.morning_parts,
      'news-sources': status?.news_sources };
    const changes = Object.entries(wanted).filter(([key, value]) => value !== current[key]);
    if (changes.length === 0) { saved.textContent = t('Planen er allerede sådan.'); dirty = false; return; }
    for (const [key, value] of changes) {
      const err = ctx.send('config', { key, value });
      if (err) { error.textContent = err; return; }
    }
    dirty = false;
    pending = wanted;
    setTimeout(() => { pending = null; }, 20000);  // refused or no status: show the printer's values again
    saved.textContent = t('Sendt til printeren. Se svaret på kvitteringen.');
  });

  fill(ctx.status());
  const summary = h('p', { class: 'note' });
  return {
    el: h('section', { class: 'view' },
      pageHead(t('Planer'), t('Hvad printeren gør af sig selv. Lige nu: morgenavisen.')),
      h('h2', { class: 'section-title', text: t('Morgenavis') }), summary, form),
    title: t('Planer'),
    update(state) {
      const s = state.status;
      if (pending && s?.online && pending['morning-time'] === s.morning_time
        && pending['morning-parts'] === s.morning_parts && pending['news-sources'] === s.news_sources) pending = null;
      if (!dirty && !pending) fill(s);
      if (s?.online) {
        const parts = describeMorningParts(s.morning_parts) || '–';
        summary.textContent = s.morning_time && s.morning_time !== 'off'
          ? t('Printes hver dag kl. {time} med {parts}.', { time: s.morning_time, parts })
          : t('Slået fra. Indhold, når den printes: {parts}.', { parts });
      } else {
        summary.textContent = t('Planen hentes fra printeren, når den er online.');
      }
    },
  };
}

// ---- The printer: status, firmware, log --------------------------------------------

export function deviceView(ctx) {
  const table = h('dl', { class: 'facts' });
  const fwText = h('p');
  const install = h('button', { type: 'button', class: 'print', hidden: true });
  const check = h('button', { type: 'button', class: 'quiet', text: t('Søg efter ny version') });
  const refresh = h('button', { type: 'button', class: 'quiet', text: t('Hent status nu') });
  const error = errorLine();

  check.addEventListener('click', () => { error.textContent = ctx.send('update', { action: 'check' }) || ''; });
  refresh.addEventListener('click', () => { error.textContent = ctx.send('status') || ''; });
  install.addEventListener('click', () => {
    const version = updateView(ctx.status()).offer;
    if (!version) return;
    const ok = window.confirm(t('Printeren henter {version}, installerer den og genstarter. Den er væk i omkring et minut. Går noget galt, starter den den gamle version igen.\n\nOpdater nu?', { version }));
    if (ok) error.textContent = ctx.send('update', { action: 'install' }) || '';
  });

  const el = h('section', { class: 'view' },
    pageHead(t('Printeren'), t('Hvordan den har det, og hvilken firmware den kører.')),
    table, h('div', { class: 'actions' }, refresh),
    h('h2', { class: 'section-title', text: t('Firmware') }), fwText,
    h('div', { class: 'actions' }, install, check), error,
    h('h2', { class: 'section-title', text: t('Log') }),
    h('p', {}, t('Printerens log, også fra før en genstart, ligger på '),
      h('a', { href: 'http://printer.local/log', text: 'printer.local/log' }),
      t('. Den kan kun åbnes på samme netværk som printeren, med samme login som firmware-siden.')));

  return {
    el,
    title: t('Printeren'),
    update(state) {
      const s = state.status;
      const rows = s?.online ? [
        [t('Tilstand'), s.printer_message ? t(s.printer_message) : s.printer || '–'],
        [t('Papir'), s.paper_low ? t('Snart tomt') : t('Ok')],
        [t('I kø'), String(s.queued ?? 0)],
        [t('Printet'), t('{printed} af {done} opgaver', { printed: s.printed ?? 0, done: s.jobs_done ?? 0 })],
        ['Wi-Fi', typeof s.rssi === 'number' ? `${signalWord(s.rssi)} (${s.rssi} dBm)` : '–'],
        [t('Adresse'), s.ip || '–'],
        [t('Tændt i'), formatUptime(s.uptime_s)],
        [t('Fri hukommelse'), typeof s.free_heap === 'number' ? `${Math.round(s.free_heap / 1024)} KB` : '–'],
        ['Firmware', String(s.version ?? '–')],
      ] : [[t('Tilstand'), state.connection === 'connected' ? t('Offline') : t('Ikke forbundet')]];
      table.replaceChildren(...rows.map(([k, v]) => h('div', {}, h('dt', { text: k }), h('dd', { text: v }))));
      const fw = updateView(s);
      fwText.textContent = fw.text || t('Vises, når printeren er online.');
      install.hidden = !fw.offer;
      install.textContent = fw.offer ? t('Opdater til {version}', { version: fw.offer }) : '';
      install.disabled = !fw.canCheck || state.updating;
      check.disabled = !fw.canCheck || state.updating;
      refresh.disabled = state.connection !== 'connected';
    },
  };
}

// ---- Connection settings ----------------------------------------------------------------

export function settingsView(ctx) {
  const s = ctx.settings();
  const id = (n) => `set-${n}`;
  const field = (name, label, attrs) => h('div', { class: 'field' },
    h('label', { for: id(name), text: label }), h('input', { id: id(name), name, ...attrs }));
  const error = errorLine();
  const form = h('form', { class: 'tool-form', novalidate: true },
    field('host', 'Broker-adresse', { value: s.host, autocomplete: 'off', spellcheck: false, inputMode: 'url',
      placeholder: 'xxxx.eu-central-1.emqxsl.com' }),
    field('user', t('Brugernavn'), { value: s.user, autocomplete: 'username', spellcheck: false }),
    field('password', t('Adgangskode'), { value: s.password, type: 'password', autocomplete: 'current-password' }),
    field('prefix', t('Emne-præfiks'), { value: s.prefix, autocomplete: 'off', spellcheck: false }),
    h('label', { class: 'choice' }, h('input', { type: 'checkbox', name: 'remember', checked: s.remember }),
      h('span', { text: t('Husk på denne enhed') })),
    h('p', { class: 'hint', text: t('Uden flueben glemmes adgangskoden, når fanen lukkes.') }),
    error,
    h('div', { class: 'actions' },
      h('button', { type: 'submit', class: 'print', text: t('Forbind') }),
      h('button', { type: 'button', class: 'quiet', text: t('Glem login'), onclick: () => {
        ctx.forget();
        form.elements.password.value = '';
        error.textContent = t('Adgangskoden er glemt på denne enhed.');
      } })));

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = form.elements;
    error.textContent = ctx.connect({
      host: f.host.value, user: f.user.value, password: f.password.value, prefix: f.prefix.value,
      remember: f.remember.checked,
    }) || '';
  });

  const state = h('p', { class: 'note' });
  return {
    el: h('section', { class: 'view' },
      pageHead(t('Forbindelse'), t('Siden taler med printeren gennem din MQTT-broker. Brug login\'et til hjemmesiden (web), ikke printerens.')),
      state, form),
    title: t('Forbindelse'),
    message(text) { error.textContent = text; },
    update(st) {
      state.textContent = st.connection === 'connected' ? t('Forbundet til {host}.', { host: ctx.settings().host })
        : st.connection === 'connecting' ? t('Forbinder…') : st.connectionMessage || t('Ikke forbundet.');
    },
  };
}

// ---- Integrations ----------------------------------------------------------------

export function integrationsView(ctx) {
  const mqtt = h('p');
  const commands = [
    ['tekst', t('printer beskeden med "Fra <navn>:"')],
    ['/morgen', t('morgenavisen nu; /morgen 07:00 eller /morgen fra')],
    ['/nyheder', t('overskrifter, fx /nyheder dr bbc')],
    ['/citat', 'dagens citat'],
    ['/sudoku', t('dagens sudoku, fx /sudoku svær')],
    ['/krydsord', 'dagens krydsord'],
    ['/skak', t('en skakopgave, eller /skak lichess')],
    ['/monster', 'et monster-navneskilt'],
    ['/status', t('svarer med printerens tilstand')],
  ];
  return {
    el: h('section', { class: 'view' },
      pageHead(t('Integrationer'), t('Andre veje til printeren end denne side.')),
      h('h2', { class: 'section-title', text: 'MQTT-broker' }), mqtt,
      h('h2', { class: 'section-title', text: t('Telegram') }),
      h('p', { text: t('Printeren har sin egen Telegram-bot. Den sættes op på printerens konsol (docs/telegram.md), og kun godkendte chats kan printe.') }),
      h('dl', { class: 'facts commands' }, commands.map(([c, d]) => h('div', {}, h('dt', { text: c }), h('dd', { text: d })))),
      h('h2', { class: 'section-title', text: t('Printerens egen side') }),
      h('p', {}, t('Hjemme kan du også bruge '), h('a', { href: 'http://printer.local', text: 'printer.local' }),
        t(', og printerens eget netværk, når den ikke kan finde dit Wi-Fi.'))),
    title: t('Integrationer'),
    update(state) {
      const s = ctx.settings();
      mqtt.textContent = state.connection === 'connected'
        ? t('Forbundet til {host} som {user}, emner {prefix}/job, /result og /status.', { host: s.host, user: s.user, prefix: s.prefix })
        : t('Ikke forbundet. Se Forbindelse.');
    },
  };
}

// ---- My tools (coming) ------------------------------------------------------------

export function mineView() {
  return {
    el: h('section', { class: 'view' },
      pageHead(t('Mine værktøjer'), t('Værktøjer, du selv har lavet eller tilpasset.')),
      h('p', { class: 'empty', text: t('Du har ingen endnu.') }),
      h('p', { text: t('Snart kan du gemme en tilpasset udgave af et værktøj, fx en indkøbsseddel med faste varer, ')
        + t('eller beskrive et nyt værktøj, som Claude laver til dig. De gemmes på printeren og kan sættes på en plan.') })),
    title: t('Mine værktøjer'),
    update() {},
  };
}

