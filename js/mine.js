// Your own tools (tool/1) and schedules: a tool's page, the editor, and the
// schedule list and form. The printer keeps both; the site sends tool-save,
// tool-delete, schedule-save and schedule-delete jobs and shows what the
// printer publishes on <prefix>/tools and <prefix>/schedules.

import {
  DAYS, DAY_NAMES, SCHEDULE_ID, buildJob, describeDays, describeJob, parseToolText, slugify,
} from './lib.js';
import { EXAMPLE_TOOL, STANDARD_TOOLS, findTool, fromDefinition, presetDefinition } from './tools.js';
import { h, toolView } from './views.js';

function pageHead(title, summary) {
  return h('header', { class: 'view-head' }, h('h1', { text: title }), summary ? h('p', { class: 'lede', text: summary }) : null);
}

const errorLine = () => h('p', { class: 'form-error', role: 'alert' });

// ---- A user-made tool's page ----------------------------------------------------------

export function userToolView(def, ctx) {
  const view = toolView(fromDefinition(def), ctx);
  const error = errorLine();
  const actions = h('div', { class: 'actions tool-admin' },
    h('a', { class: 'button-link', href: `#/chat/${def.id}`, text: 'Ret med Claude' }),
    h('a', { class: 'button-link', href: `#/edit/${def.id}`, text: 'Rediger' }),
    h('a', { class: 'button-link', href: `#/plans?tool=${def.id}`, text: 'Planlæg' }),
    h('button', { type: 'button', class: 'quiet', text: 'Slet', onclick: () => {
      if (!window.confirm(`Slet "${def.title}" fra printeren? Planer, der bruger det, holder op med at printe.`)) return;
      const err = ctx.send('tool-delete', { tool: def.id });
      if (err) error.textContent = err;
      else ctx.go('mine');
    } }));
  view.el.append(h('div', { class: 'admin' }, actions, error));
  return view;
}

// ---- The editor: from a standard tool, or the definition itself -----------------------

export function editorView(ctx, def = null) {
  const error = errorLine();
  const status = h('p', { class: 'note', 'aria-live': 'polite' });
  const existing = () => ctx.userTools().map((t) => t.id);

  // A: a standard tool with your choices, saved as one click ("Svær sudoku").
  const presetTitle = h('input', { autocomplete: 'off', placeholder: 'Fx Svær sudoku', id: 'preset-title' });
  const baseName = `base-${Math.random().toString(36).slice(2, 7)}`;
  const holder = h('div');
  let embedded = null;
  const pick = (id) => {
    const tool = findTool(id);
    embedded = toolView(tool, ctx, { embedded: true });
    holder.replaceChildren(embedded.el);
    if (!presetTitle.value || presetTitle.dataset.auto === '1') {
      presetTitle.value = tool.title;
      presetTitle.dataset.auto = '1';
    }
    embedded.shown?.();
  };
  presetTitle.addEventListener('input', () => { presetTitle.dataset.auto = '0'; });
  const bases = STANDARD_TOOLS.filter((t) => t.kind !== 'text' && t.kind !== 'doc');
  const chips = h('div', { class: 'choice-row' }, bases.map((t, i) => h('label', { class: 'choice' },
    h('input', { type: 'radio', name: baseName, value: t.id, checked: i === 0, onchange: () => pick(t.id) }),
    h('span', { text: t.title }))));
  const presetError = errorLine();
  const presetButton = h('button', { type: 'button', class: 'print', text: 'Gem som mit værktøj', 'data-print': '',
    onclick: () => {
      presetError.textContent = '';
      const title = presetTitle.value.trim();
      if (!title) { presetError.textContent = 'Giv værktøjet et navn.'; return; }
      const kind = chips.querySelector('input:checked').value;
      let job;
      try {
        job = buildJob(findTool(kind).kind, embedded.values(), 'x');
      } catch (err) {
        presetError.textContent = err.message;
        return;
      }
      let id = slugify(title);
      for (let n = 2; existing().includes(id); n++) id = `${slugify(title, 21)}-${n}`;
      const err = ctx.send('tool-save', { tool: presetDefinition(id, title, findTool(kind).kind, job) });
      if (err) presetError.textContent = err;
      else ctx.afterSave(id);
    } });

  // B: the definition itself (tool/1 JSON): what Claude writes in the chat too.
  const text = h('textarea', { class: 'code', rows: 22, spellcheck: false, id: 'tool-json' });
  text.value = def ? JSON.stringify(def, null, 2) : EXAMPLE_TOOL;
  const check = () => {
    error.textContent = '';
    let parsed;
    try {
      parsed = parseToolText(text.value);
    } catch (err) {
      status.textContent = err.message;
      status.classList.add('bad');
      ctx.previewDraft(null);
      return null;
    }
    const why = ctx.checkTool(text.value);
    if (why === null) {
      status.textContent = 'Forhåndsvisningen indlæses…';
    } else if (why) {
      status.textContent = `Printeren ville sige nej: ${why}`;
      status.classList.add('bad');
      ctx.previewDraft(null);
      return null;
    } else {
      const overwrite = !def && existing().includes(parsed.id);
      status.textContent = overwrite ? `Klar. Der findes allerede et værktøj med id "${parsed.id}": det bliver erstattet.`
        : 'Klar til at gemme. Forhåndsvisningen viser standardværdierne.';
    }
    status.classList.remove('bad');
    ctx.previewDraft(text.value);
    return parsed;
  };
  text.addEventListener('input', check);
  const save = h('button', { type: 'button', class: 'print', text: 'Gem værktøj', 'data-print': '', onclick: () => {
    const parsed = check();
    if (!parsed) { error.textContent = status.textContent; return; }
    const err = ctx.send('tool-save', { tool: parsed });
    if (err) error.textContent = err;
    else ctx.afterSave(parsed.id);
  } });

  const el = h('section', { class: 'view' },
    pageHead(def ? `Rediger ${def.title}` : 'Nyt værktøj',
      def ? 'Ret definitionen og gem. Planer, der bruger værktøjet, printer den nye udgave.'
        : 'Gem et standardværktøj med dine valg, eller byg dit eget. Værktøjerne gemmes på printeren.'),
    def ? null : h('h2', { class: 'section-title', text: 'Ud fra et standardværktøj' }),
    def ? null : h('div', { class: 'tool-form' },
      h('div', { class: 'field' }, h('label', { for: 'preset-title', text: 'Navn' }), presetTitle),
      h('fieldset', { class: 'choices' }, h('legend', { text: 'Værktøj' }), chips),
      holder, presetError, h('div', { class: 'actions' }, presetButton)),
    h('h2', { class: 'section-title', text: def ? 'Definition' : 'Byg dit eget' }),
    h('p', {}, 'Et værktøj er felter og en opgave, hvor ', h('code', { text: '{{navn}}' }),
      ' sætter feltets værdi ind. ', h('a', { href: 'docs/tool.md', text: 'Formatet' }),
      '. Chatten kan også skrive det for dig.'),
    h('div', { class: 'tool-form' },
      h('div', { class: 'field' }, h('label', { for: 'tool-json', text: 'Definition (tool/1)' }), text, status),
      error, h('div', { class: 'actions' }, save)));

  return {
    el,
    title: def ? `Rediger ${def.title}` : 'Nyt værktøj',
    setDefinition(value) {  // from the chat
      text.value = value;
      check();
      text.scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
    shown() {
      if (!def) pick(bases[0].id);
      check();
    },
    recheck() { check(); },
    update() {},
  };
}

// ---- Schedules ----------------------------------------------------------------------

function whatLabel(job, ctx) {
  if (job?.kind === 'tool') return ctx.userTools().find((t) => t.id === job.tool)?.title ?? `Værktøj ${job.tool} (slettet?)`;
  return describeJob(job ?? {});
}

export function schedulesSection(ctx, { tool: preselect = '' } = {}) {
  const list = h('ul', { class: 'schedule-list' });
  const listError = errorLine();

  // The form: what (a tool), its values, when.
  const what = h('select', { id: 'plan-what' });
  const holder = h('div');
  let current = null;
  const title = h('input', { id: 'plan-title', autocomplete: 'off', placeholder: 'Valgfri' });
  const time = h('input', { type: 'time', value: '07:00', class: 'time', id: 'plan-time' });
  const dayBoxes = DAYS.map((d, i) => h('label', { class: 'choice' },
    h('input', { type: 'checkbox', value: d, checked: i < 5 }), h('span', { text: DAY_NAMES[d] })));
  const formError = errorLine();
  const saved = h('p', { class: 'note', 'aria-live': 'polite' });

  let wantTool = preselect;  // "Planlæg" on a tool: select it once the printer's list has it
  const options = () => {
    const keep = wantTool && ctx.userTools().some((t) => t.id === wantTool) ? `mine:${wantTool}` : what.value || '';
    const std = h('optgroup', { label: 'Værktøjer' }, STANDARD_TOOLS.filter((t) => t.kind !== 'text')
      .map((t) => h('option', { value: `std:${t.id}`, text: t.title })));
    const mine = ctx.userTools();
    const own = mine.length ? h('optgroup', { label: 'Mine værktøjer' }, mine.map((t) => h('option', { value: `mine:${t.id}`, text: t.title }))) : null;
    what.replaceChildren(...[own, std].filter(Boolean));
    if (keep && [...what.options].some((o) => o.value === keep)) {
      what.value = keep;
      if (keep === `mine:${wantTool}`) wantTool = '';
    }
  };
  const pick = () => {
    const [type, id] = what.value.split(':');
    const def = type === 'mine' ? ctx.userTools().find((t) => t.id === id) : null;
    const tool = def ? fromDefinition(def) : findTool(id);
    if (!tool) return;
    current = { tool, view: toolView(tool, ctx, { embedded: true }) };
    holder.replaceChildren(current.view.el);
    current.view.shown?.();
  };
  what.addEventListener('change', pick);

  const saveButton = h('button', { type: 'button', class: 'print', text: 'Gem planen', 'data-print': '', onclick: () => {
    formError.textContent = '';
    saved.textContent = '';
    if (!current) return;
    const days = dayBoxes.filter((l) => l.firstChild.checked).map((l) => l.firstChild.value);
    let job;
    try {
      const { id: _drop, ...rest } = buildJob(current.tool.kind, current.view.values(), 'x');
      job = rest;
    } catch (err) {
      formError.textContent = err.message;
      return;
    }
    const name = title.value.trim() || current.tool.title;
    const taken = ctx.schedules().map((s) => s.id);
    let id = slugify(name, 15);
    for (let n = 2; taken.includes(id); n++) id = `${slugify(name, 12)}-${n}`;
    if (!SCHEDULE_ID.test(id)) id = `plan-${Date.now() % 100000}`;
    const schedule = { schedule: 1, id, title: name, time: time.value,
      days: days.length === 7 ? 'daily' : days, job };
    const err = ctx.send('schedule-save', { schedule });
    if (err) formError.textContent = err;
    else saved.textContent = `Sendt til printeren: ${name}, ${describeDays(schedule.days)} kl. ${time.value}.`;
  } });

  const warn = h('div');
  const render = () => {
    warn.replaceChildren(...[topicsWarning(ctx, 'schedules')].filter(Boolean));
    const items = ctx.schedules();
    if (!items.length) {
      list.replaceChildren(h('li', { class: 'empty-line', text: 'Ingen planer endnu.' }));
      return;
    }
    list.replaceChildren(...items.map((s) => h('li', { class: s.on === false ? 'paused' : '' },
      h('div', { class: 'schedule-text' },
        h('strong', { text: s.title || s.id }),
        h('span', { text: `${describeDays(s.days)} kl. ${s.time}${s.on === false ? ', på pause' : ''}` }),
        h('span', { class: 'quiet-text', text: whatLabel(s.job, ctx) })),
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'quiet', text: s.on === false ? 'Genoptag' : 'Sæt på pause', onclick: () => {
          listError.textContent = ctx.send('schedule-save', { schedule: { ...s, on: s.on === false } }) || '';
        } }),
        h('button', { type: 'button', class: 'quiet', text: 'Slet', onclick: () => {
          if (!window.confirm(`Slet planen "${s.title || s.id}"?`)) return;
          listError.textContent = ctx.send('schedule-delete', { schedule: s.id }) || '';
        } })))));
  };

  const el = h('div', {},
    h('h2', { class: 'section-title', text: 'Andre planer' }),
    h('p', { class: 'note', text: 'Ethvert værktøj, også dine egne, kan printes af sig selv på faste tidspunkter.' }),
    warn, list, listError,
    h('h3', { class: 'sub-title', text: 'Ny plan' }),
    h('div', { class: 'tool-form' },
      h('div', { class: 'field' }, h('label', { for: 'plan-what', text: 'Hvad skal printes' }), what),
      holder,
      h('div', { class: 'field' }, h('label', { for: 'plan-time', text: 'Klokken' }), time),
      h('fieldset', { class: 'choices' }, h('legend', { text: 'Dage' }), h('div', { class: 'choice-row' }, dayBoxes)),
      h('div', { class: 'field' }, h('label', { for: 'plan-title', text: 'Navn på planen' }), title),
      saved, formError, h('div', { class: 'actions' }, saveButton)));

  let lastTools = '';
  return {
    el,
    shown() {
      options();
      pick();
      render();
    },
    update() {
      const key = JSON.stringify(ctx.userTools().map((t) => [t.id, t.title]));
      if (key !== lastTools) {
        lastTools = key;
        const before = what.value;
        options();
        if (what.value !== before) pick();
      }
      render();
    },
  };
}

// When the broker's rules were made before tools and schedules existed.
export function topicsWarning(ctx, topic) {
  const missing = ctx.missingTopics?.() ?? [];
  const hit = missing.find((t) => t.endsWith(`/${topic}`));
  if (!hit) return null;
  return h('p', { class: 'warning' }, `Brokeren lader ikke hjemmesiden læse ${hit}. Tilføj en regel i EMQX-konsollen under `,
    h('em', { text: 'Access Control → Client Authorization' }),
    `: web må abonnere på ${hit}, og printer må publicere på det. Se docs/mqtt.md.`);
}

// ---- About (no tools yet) ------------------------------------------------------------

export function mineView(ctx) {
  const list = h('ul', { class: 'schedule-list' });
  const warn = h('div');
  const render = () => {
    warn.replaceChildren(...[topicsWarning(ctx, 'tools')].filter(Boolean));
    const tools = ctx.userTools();
    list.replaceChildren(...(tools.length ? tools.map((t) => h('li', {},
      h('div', { class: 'schedule-text' }, h('a', { href: `#/mine/${t.id}`, text: t.title }),
        h('span', { class: 'quiet-text', text: t.summary || (t.fields?.length ? `${t.fields.length} felter` : 'Uden felter') })),
      h('div', { class: 'actions' }, h('a', { class: 'button-link', href: `#/edit/${t.id}`, text: 'Rediger' }))))
      : [h('li', { class: 'empty-line', text: 'Du har ingen endnu.' })]));
  };
  return {
    el: h('section', { class: 'view' },
      pageHead('Mine værktøjer', 'Værktøjer, du selv har lavet eller tilpasset. De gemmes på printeren, så alle, der bruger den, ser dem.'),
      warn, list,
      h('div', { class: 'actions' }, h('a', { class: 'button-link primary', href: '#/new', text: 'Nyt værktøj' }))),
    title: 'Mine værktøjer',
    shown: render,
    update: render,
  };
}
