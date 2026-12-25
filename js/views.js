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
  const fs = h('fieldset', { class: 'choices' }, h('legend', { text: field.label }));
  const row = h('div', { class: 'choice-row' });
  for (const opt of field.options) {
    row.append(h('label', { class: 'choice' },
      h('input', { type, name, value: opt.value, checked: selected.includes(opt.value), onchange: onChange }),
      h('span', { text: opt.label })));
  }
  fs.append(row);
  if (field.hint) fs.append(h('p', { class: 'hint', text: field.hint }));
  return fs;
}

function readChoice(fs, type) {
  const inputs = [...fs.querySelectorAll('input')];
  if (type === 'radio') return inputs.find((i) => i.checked)?.value ?? '';
  return inputs.filter((i) => i.checked).map((i) => i.value);
}

function textField(field, value, onChange) {
  const id = nextId(field.name);
  const wrap = h('div', { class: 'field' }, h('label', { for: id, text: field.label }));
  let input;
  if (field.type === 'text') {
    input = h('input', { id, value, autocomplete: 'off', placeholder: field.placeholder ?? '', oninput: onChange });
  } else if (field.type === 'number') {
    input = h('input', { id, type: 'number', step: 1, value: String(value ?? ''), min: field.min, max: field.max,
      inputMode: 'numeric', class: 'number', oninput: onChange });
  } else if (field.type === 'list') {
    input = h('textarea', { id, rows: Math.max(4, (value?.length ?? 0) + 1), spellcheck: true, oninput: onChange,
      class: 'paper-input list', placeholder: field.placeholder ?? 'Én pr. linje' });
    input.value = Array.isArray(value) ? value.join('\n') : value ?? '';
  } else {
    input = h('textarea', {
      id, rows: field.rows ?? 4, spellcheck: field.type !== 'json', oninput: onChange,
      class: field.type === 'json' ? 'code' : 'paper-input',
    });
    input.value = value;
  }
  wrap.append(input);
  if (field.type === 'list') wrap.append(h('p', { class: 'hint', text: 'Én pr. linje.' }));
  const note = h('p', { class: 'count', 'aria-live': 'polite' });
  wrap.append(note);
  if (field.hint) wrap.append(h('p', { class: 'hint', text: field.hint }));
  const refresh = () => {
    note.classList.remove('over');
    if (field.type === 'json') {
      if (!input.value.trim()) { note.textContent = ''; return; }
      try {
        JSON.parse(input.value);
        note.textContent = `Gyldig JSON, ${Math.ceil(utf8Length(input.value) / 1024)} KB`;
      } catch (err) {
        note.textContent = `Ikke gyldig JSON endnu: ${err.message}`;
        note.classList.add('over');
      }
    } else if (field.maxBytes && field.type === 'textarea') {
      const left = field.maxBytes - utf8Length(input.value);
      note.textContent = left >= 0 ? `Plads til ${left} tegn mere` : `${-left} tegn for meget`;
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
  const button = h('button', { type: 'submit', class: 'print', text: tool.button, 'data-print': '' });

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
      const fs = h('div', { class: 'field' }, h('label', { class: 'choice' }, box, h('span', { text: field.label })),
        field.hint ? h('p', { class: 'hint', text: field.hint }) : null);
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
      const t = textField(field, values[field.name], changed(field.name));
      const read = field.type === 'list' ? () => listValue(t.input.value)
        : field.type === 'number' ? () => (t.input.value === '' ? undefined : Number.parseInt(t.input.value, 10))
          : () => t.input.value;
      controls.set(field.name, {
        el: t.input,
        read,
        write: (v) => { t.input.value = Array.isArray(v) ? v.join('\n') : v ?? ''; t.refresh(); },
      });
      form.append(t.wrap);
    }
  }
  sync();
  const reroll = tool.seed ? h('button', { type: 'button', class: 'quiet', text: tool.seed.button, onclick: () => {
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
    : h('section', { class: 'view tool' }, pageHead(tool.title, tool.summary), form);
  return {
    el,
    title: tool.title,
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
  const puzzles = [['', 'Ingen'], ['sudoku', 'Sudoku'], ['crossword', 'Krydsord'], ['chess', 'Skakopgave']]
    .map(([value, label]) => h('label', { class: 'choice' },
      h('input', { type: 'radio', name: puzzleName, value, onchange: markDirty }), h('span', { text: label })));
  const sources = NEWS_SOURCES.map((value) => h('label', { class: 'choice' },
    h('input', { type: 'checkbox', value, onchange: markDirty }), h('span', { text: NEWS_NAMES[value] })));

  const fill = (status) => {
    const t = status?.morning_time;
    daily.checked = Boolean(t && t !== 'off');
    if (daily.checked) time.value = t.padStart(5, '0');
    time.disabled = !daily.checked;
    const p = parseMorningParts(status?.morning_parts ?? 'quote,news,crossword') ?? { quote: true, news: true, puzzle: '' };
    quote.checked = p.quote;
    news.checked = p.news;
    for (const l of puzzles) l.firstChild.checked = l.firstChild.value === p.puzzle;
    const src = (status?.news_sources ?? 'dr,bbc').split(',');
    for (const l of sources) l.firstChild.checked = src.includes(l.firstChild.value);
  };

  const button = h('button', { type: 'submit', class: 'print', text: 'Gem planen', 'data-print': '' });
  const form = h('form', { class: 'tool-form', novalidate: true },
    h('fieldset', { class: 'choices' }, h('legend', { text: 'Hvornår' }),
      h('div', { class: 'choice-row' },
        h('label', { class: 'choice' }, daily, h('span', { text: 'Print hver dag kl.' })), time)),
    h('fieldset', { class: 'choices' }, h('legend', { text: 'Indhold' }),
      h('div', { class: 'choice-row' },
        h('label', { class: 'choice' }, quote, h('span', { text: 'Citat' })),
        h('label', { class: 'choice' }, news, h('span', { text: 'Nyheder' })))),
    h('fieldset', { class: 'choices' }, h('legend', { text: 'Opgave' }), h('div', { class: 'choice-row' }, puzzles),
      h('p', { class: 'hint', text: 'Én opgave om dagen, i den sværhed der passer til ugedagen.' })),
    h('fieldset', { class: 'choices' }, h('legend', { text: 'Nyhedskilder' }), h('div', { class: 'choice-row' }, sources),
      h('p', { class: 'hint', text: 'Gælder også Nyheder-værktøjet, når der ikke er valgt kilder.' })),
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
    if (!wanted['morning-parts']) { error.textContent = 'Vælg mindst én ting til morgenavisen.'; return; }
    if (!wanted['news-sources']) { error.textContent = 'Vælg mindst én nyhedskilde.'; return; }
    const current = { 'morning-time': status?.morning_time, 'morning-parts': status?.morning_parts,
      'news-sources': status?.news_sources };
    const changes = Object.entries(wanted).filter(([key, value]) => value !== current[key]);
    if (changes.length === 0) { saved.textContent = 'Planen er allerede sådan.'; dirty = false; return; }
    for (const [key, value] of changes) {
      const err = ctx.send('config', { key, value });
      if (err) { error.textContent = err; return; }
    }
    dirty = false;
    pending = wanted;
    setTimeout(() => { pending = null; }, 20000);  // refused or no status: show the printer's values again
    saved.textContent = 'Sendt til printeren. Se svaret på kvitteringen.';
  });

  fill(ctx.status());
  const summary = h('p', { class: 'note' });
  return {
    el: h('section', { class: 'view' },
      pageHead('Planer', 'Hvad printeren gør af sig selv. Lige nu: morgenavisen.'),
      h('h2', { class: 'section-title', text: 'Morgenavis' }), summary, form),
    title: 'Planer',
    update(state) {
      const s = state.status;
      if (pending && s?.online && pending['morning-time'] === s.morning_time
        && pending['morning-parts'] === s.morning_parts && pending['news-sources'] === s.news_sources) pending = null;
      if (!dirty && !pending) fill(s);
      if (s?.online) {
        const parts = describeMorningParts(s.morning_parts) || '–';
        summary.textContent = s.morning_time && s.morning_time !== 'off'
          ? `Printes hver dag kl. ${s.morning_time} med ${parts}.` : `Slået fra. Indhold, når den printes: ${parts}.`;
      } else {
        summary.textContent = 'Planen hentes fra printeren, når den er online.';
      }
    },
  };
}

// ---- The printer: status, firmware, log --------------------------------------------

export function deviceView(ctx) {
  const table = h('dl', { class: 'facts' });
  const fwText = h('p');
  const install = h('button', { type: 'button', class: 'print', hidden: true });
  const check = h('button', { type: 'button', class: 'quiet', text: 'Søg efter ny version' });
  const refresh = h('button', { type: 'button', class: 'quiet', text: 'Hent status nu' });
  const error = errorLine();

  check.addEventListener('click', () => { error.textContent = ctx.send('update', { action: 'check' }) || ''; });
  refresh.addEventListener('click', () => { error.textContent = ctx.send('status') || ''; });
  install.addEventListener('click', () => {
    const version = updateView(ctx.status()).offer;
    if (!version) return;
    const ok = window.confirm(`Printeren henter ${version}, installerer den og genstarter. `
      + 'Den er væk i omkring et minut. Går noget galt, starter den den gamle version igen.\n\nOpdater nu?');
    if (ok) error.textContent = ctx.send('update', { action: 'install' }) || '';
  });

  const el = h('section', { class: 'view' },
    pageHead('Printeren', 'Hvordan den har det, og hvilken firmware den kører.'),
    table, h('div', { class: 'actions' }, refresh),
    h('h2', { class: 'section-title', text: 'Firmware' }), fwText,
    h('div', { class: 'actions' }, install, check), error,
    h('h2', { class: 'section-title', text: 'Log' }),
    h('p', {}, 'Printerens log, også fra før en genstart, ligger på ',
      h('a', { href: 'http://printer.local/log', text: 'printer.local/log' }),
      '. Den kan kun åbnes på samme netværk som printeren, med samme login som firmware-siden.'));

  return {
    el,
    title: 'Printeren',
    update(state) {
      const s = state.status;
      const rows = s?.online ? [
        ['Tilstand', s.printer_message || s.printer || '–'],
        ['Papir', s.paper_low ? 'Snart tomt' : 'Ok'],
        ['I kø', String(s.queued ?? 0)],
        ['Printet', `${s.printed ?? 0} af ${s.jobs_done ?? 0} opgaver`],
        ['Wi-Fi', typeof s.rssi === 'number' ? `${signalWord(s.rssi)} (${s.rssi} dBm)` : '–'],
        ['Adresse', s.ip || '–'],
        ['Tændt i', formatUptime(s.uptime_s)],
        ['Fri hukommelse', typeof s.free_heap === 'number' ? `${Math.round(s.free_heap / 1024)} KB` : '–'],
        ['Firmware', String(s.version ?? '–')],
      ] : [['Tilstand', state.connection === 'connected' ? 'Offline' : 'Ikke forbundet']];
      table.replaceChildren(...rows.map(([k, v]) => h('div', {}, h('dt', { text: k }), h('dd', { text: v }))));
      const fw = updateView(s);
      fwText.textContent = fw.text || 'Vises, når printeren er online.';
      install.hidden = !fw.offer;
      install.textContent = fw.offer ? `Opdater til ${fw.offer}` : '';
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
    field('user', 'Brugernavn', { value: s.user, autocomplete: 'username', spellcheck: false }),
    field('password', 'Adgangskode', { value: s.password, type: 'password', autocomplete: 'current-password' }),
    field('prefix', 'Emne-præfiks', { value: s.prefix, autocomplete: 'off', spellcheck: false }),
    h('label', { class: 'choice' }, h('input', { type: 'checkbox', name: 'remember', checked: s.remember }),
      h('span', { text: 'Husk på denne enhed' })),
    h('p', { class: 'hint', text: 'Uden flueben glemmes adgangskoden, når fanen lukkes.' }),
    error,
    h('div', { class: 'actions' },
      h('button', { type: 'submit', class: 'print', text: 'Forbind' }),
      h('button', { type: 'button', class: 'quiet', text: 'Glem login', onclick: () => {
        ctx.forget();
        form.elements.password.value = '';
        error.textContent = 'Adgangskoden er glemt på denne enhed.';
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
      pageHead('Forbindelse', 'Siden taler med printeren gennem din MQTT-broker. Brug login\'et til hjemmesiden (web), ikke printerens.'),
      state, form),
    title: 'Forbindelse',
    message(text) { error.textContent = text; },
    update(st) {
      state.textContent = st.connection === 'connected' ? `Forbundet til ${ctx.settings().host}.`
        : st.connection === 'connecting' ? 'Forbinder…' : st.connectionMessage || 'Ikke forbundet.';
    },
  };
}

// ---- Integrations ----------------------------------------------------------------

export function integrationsView(ctx) {
  const mqtt = h('p');
  const commands = [
    ['tekst', 'printer beskeden med "Fra <navn>:"'],
    ['/morgen', 'morgenavisen nu; /morgen 07:00 eller /morgen fra'],
    ['/nyheder', 'overskrifter, fx /nyheder dr bbc'],
    ['/citat', 'dagens citat'],
    ['/sudoku', 'dagens sudoku, fx /sudoku svær'],
    ['/krydsord', 'dagens krydsord'],
    ['/skak', 'en skakopgave, eller /skak lichess'],
    ['/monster', 'et monster-navneskilt'],
    ['/status', 'svarer med printerens tilstand'],
  ];
  return {
    el: h('section', { class: 'view' },
      pageHead('Integrationer', 'Andre veje til printeren end denne side.'),
      h('h2', { class: 'section-title', text: 'MQTT-broker' }), mqtt,
      h('h2', { class: 'section-title', text: 'Telegram' }),
      h('p', { text: 'Printeren har sin egen Telegram-bot. Den sættes op på printerens konsol (docs/telegram.md), og kun godkendte chats kan printe.' }),
      h('dl', { class: 'facts commands' }, commands.map(([c, d]) => h('div', {}, h('dt', { text: c }), h('dd', { text: d })))),
      h('h2', { class: 'section-title', text: 'Printerens egen side' }),
      h('p', {}, 'Hjemme kan du også bruge ', h('a', { href: 'http://printer.local', text: 'printer.local' }),
        ', og printerens eget netværk, når den ikke kan finde dit Wi-Fi.')),
    title: 'Integrationer',
    update(state) {
      const s = ctx.settings();
      mqtt.textContent = state.connection === 'connected'
        ? `Forbundet til ${s.host} som ${s.user}, emner ${s.prefix}/job, /result og /status.`
        : 'Ikke forbundet. Se Forbindelse.';
    },
  };
}

// ---- My tools (coming) ------------------------------------------------------------

export function mineView() {
  return {
    el: h('section', { class: 'view' },
      pageHead('Mine værktøjer', 'Værktøjer, du selv har lavet eller tilpasset.'),
      h('p', { class: 'empty', text: 'Du har ingen endnu.' }),
      h('p', { text: 'Snart kan du gemme en tilpasset udgave af et værktøj, fx en indkøbsseddel med faste varer, '
        + 'eller beskrive et nyt værktøj, som Claude laver til dig. De gemmes på printeren og kan sættes på en plan.' })),
    title: 'Mine værktøjer',
    update() {},
  };
}

