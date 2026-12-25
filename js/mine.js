// Your own tools (tool/1) and schedules: a tool's page, the editor, and the
// schedule list and form. The printer keeps both; the site sends tool-save,
// tool-delete, schedule-save and schedule-delete jobs and shows what the
// printer publishes on <prefix>/tools and <prefix>/schedules.

import {
  DAYS, DAY_NAMES, SCHEDULE_ID, buildJob, describeDays, describeJob, parseToolText, slugify,
} from './lib.js';
import { t } from './i18n.js';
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
    h('a', { class: 'button-link', href: `#/chat/${def.id}`, text: t('Ret med Claude') }),
    h('a', { class: 'button-link', href: `#/edit/${def.id}`, text: t('Rediger') }),
    h('a', { class: 'button-link', href: `#/plans?tool=${def.id}`, text: t('Planlæg') }),
    h('button', { type: 'button', class: 'quiet', text: t('Slet'), onclick: () => {
      if (!window.confirm(t('Slet "{title}" fra printeren? Planer, der bruger det, holder op med at printe.', { title: def.title }))) return;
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
  const existing = () => ctx.userTools().map((x) => x.id);

  // A: a standard tool with your choices, saved as one click ("Svær sudoku").
  const presetTitle = h('input', { autocomplete: 'off', placeholder: t('Fx Svær sudoku'), id: 'preset-title' });
  const baseName = `base-${Math.random().toString(36).slice(2, 7)}`;
  const holder = h('div');
  let embedded = null;
  const pick = (id) => {
    const tool = findTool(id);
    embedded = toolView(tool, ctx, { embedded: true });
    holder.replaceChildren(embedded.el);
    if (!presetTitle.value || presetTitle.dataset.auto === '1') {
      presetTitle.value = t(tool.title);
      presetTitle.dataset.auto = '1';
    }
    embedded.shown?.();
  };
  presetTitle.addEventListener('input', () => { presetTitle.dataset.auto = '0'; });
  const bases = STANDARD_TOOLS.filter((x) => x.kind !== 'text' && x.kind !== 'doc');
  const chips = h('div', { class: 'choice-row' }, bases.map((x, i) => h('label', { class: 'choice' },
    h('input', { type: 'radio', name: baseName, value: x.id, checked: i === 0, onchange: () => pick(x.id) }),
    h('span', { text: t(x.title) }))));
  const presetError = errorLine();
  const presetButton = h('button', { type: 'button', class: 'print', text: t('Gem som mit værktøj'), 'data-print': '',
    onclick: () => {
      presetError.textContent = '';
      const title = presetTitle.value.trim();
      if (!title) { presetError.textContent = t('Giv værktøjet et navn.'); return; }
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
  text.value = def ? JSON.stringify(def, null, 2) : t(EXAMPLE_TOOL);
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
      status.textContent = t('Forhåndsvisningen indlæses…');
    } else if (why) {
      status.textContent = t('Printeren ville sige nej: {why}', { why });
      status.classList.add('bad');
      ctx.previewDraft(null);
      return null;
    } else {
      const overwrite = !def && existing().includes(parsed.id);
      status.textContent = overwrite ? t('Klar. Der findes allerede et værktøj med id "{id}": det bliver erstattet.', { id: parsed.id })
        : t('Klar til at gemme. Forhåndsvisningen viser standardværdierne.');
    }
    status.classList.remove('bad');
    ctx.previewDraft(text.value);
    return parsed;
  };
  text.addEventListener('input', check);
  const save = h('button', { type: 'button', class: 'print', text: t('Gem værktøj'), 'data-print': '', onclick: () => {
    const parsed = check();
    if (!parsed) { error.textContent = status.textContent; return; }
    const err = ctx.send('tool-save', { tool: parsed });
    if (err) error.textContent = err;
    else ctx.afterSave(parsed.id);
  } });

  const el = h('section', { class: 'view' },
    pageHead(def ? t('Rediger {title}', { title: def.title }) : t('Nyt værktøj'),
      def ? t('Ret definitionen og gem. Planer, der bruger værktøjet, printer den nye udgave.')
        : t('Gem et standardværktøj med dine valg, eller byg dit eget. Værktøjerne gemmes på printeren.')),
    def ? null : h('h2', { class: 'section-title', text: t('Ud fra et standardværktøj') }),
    def ? null : h('div', { class: 'tool-form' },
      h('div', { class: 'field' }, h('label', { for: 'preset-title', text: t('Navn') }), presetTitle),
      h('fieldset', { class: 'choices' }, h('legend', { text: t('Værktøj') }), chips),
      holder, presetError, h('div', { class: 'actions' }, presetButton)),
    h('h2', { class: 'section-title', text: def ? t('Definition') : t('Byg dit eget') }),
    h('p', {}, t('Et værktøj er felter og en opgave, hvor '), h('code', { text: '{{navn}}' }),
      t(' sætter feltets værdi ind. '), h('a', { href: 'docs/tool.md', text: t('Formatet') }),
      t('. Chatten kan også skrive det for dig.')),
    h('div', { class: 'tool-form' },
      h('div', { class: 'field' }, h('label', { for: 'tool-json', text: t('Definition (tool/1)') }), text, status),
      error, h('div', { class: 'actions' }, save)));

  return {
    el,
    title: def ? t('Rediger {title}', { title: def.title }) : t('Nyt værktøj'),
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
  if (job?.kind === 'tool') return ctx.userTools().find((x) => x.id === job.tool)?.title ?? t('Værktøj {tool} (slettet?)', { tool: job.tool });
  return describeJob(job ?? {});
}

export function schedulesSection(ctx, { tool: preselect = '' } = {}) {
  const list = h('ul', { class: 'schedule-list' });
  const listError = errorLine();

  // The form: what (a tool), its values, when.
  const what = h('select', { id: 'plan-what' });
  const holder = h('div');
  let current = null;
  const title = h('input', { id: 'plan-title', autocomplete: 'off', placeholder: t('Valgfri') });
  const time = h('input', { type: 'time', value: '07:00', class: 'time', id: 'plan-time' });
  const dayBoxes = DAYS.map((d, i) => h('label', { class: 'choice' },
    h('input', { type: 'checkbox', value: d, checked: i < 5 }), h('span', { text: t(DAY_NAMES[d]) })));
  const formError = errorLine();
  const saved = h('p', { class: 'note', 'aria-live': 'polite' });

  let wantTool = preselect;  // "Planlæg" on a tool: select it once the printer's list has it
  const options = () => {
    const keep = wantTool && ctx.userTools().some((x) => x.id === wantTool) ? `mine:${wantTool}` : what.value || '';
    const std = h('optgroup', { label: t('Værktøjer') }, STANDARD_TOOLS.filter((x) => x.kind !== 'text')
      .map((x) => h('option', { value: `std:${x.id}`, text: t(x.title) })));
    const mine = ctx.userTools();
    const own = mine.length ? h('optgroup', { label: t('Mine værktøjer') }, mine.map((x) => h('option', { value: `mine:${x.id}`, text: x.title }))) : null;
    what.replaceChildren(...[own, std].filter(Boolean));
    if (keep && [...what.options].some((o) => o.value === keep)) {
      what.value = keep;
      if (keep === `mine:${wantTool}`) wantTool = '';
    }
  };
  const pick = () => {
    const [type, id] = what.value.split(':');
    const def = type === 'mine' ? ctx.userTools().find((x) => x.id === id) : null;
    const tool = def ? fromDefinition(def) : findTool(id);
    if (!tool) return;
    current = { tool, view: toolView(tool, ctx, { embedded: true }) };
    holder.replaceChildren(current.view.el);
    current.view.shown?.();
  };
  what.addEventListener('change', pick);

  const saveButton = h('button', { type: 'button', class: 'print', text: t('Gem planen'), 'data-print': '', onclick: () => {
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
    const name = title.value.trim() || t(current.tool.title);
    const taken = ctx.schedules().map((s) => s.id);
    let id = slugify(name, 15);
    for (let n = 2; taken.includes(id); n++) id = `${slugify(name, 12)}-${n}`;
    if (!SCHEDULE_ID.test(id)) id = `plan-${Date.now() % 100000}`;
    const schedule = { schedule: 1, id, title: name, time: time.value,
      days: days.length === 7 ? 'daily' : days, job };
    const err = ctx.send('schedule-save', { schedule });
    if (err) formError.textContent = err;
    else saved.textContent = t('Sendt til printeren: {name}, {days} kl. {time}.', { name, days: describeDays(schedule.days), time: time.value });
  } });

  const warn = h('div');
  const render = () => {
    warn.replaceChildren(...[topicsWarning(ctx, 'schedules')].filter(Boolean));
    const items = ctx.schedules();
    if (!items.length) {
      list.replaceChildren(h('li', { class: 'empty-line', text: t('Ingen planer endnu.') }));
      return;
    }
    list.replaceChildren(...items.map((s) => h('li', { class: s.on === false ? 'paused' : '' },
      h('div', { class: 'schedule-text' },
        h('strong', { text: s.title || s.id }),
        h('span', { text: t('{days} kl. {time}', { days: describeDays(s.days), time: s.time }) + (s.on === false ? t(', på pause') : '') }),
        h('span', { class: 'quiet-text', text: whatLabel(s.job, ctx) })),
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'quiet', text: s.on === false ? t('Genoptag') : t('Sæt på pause'), onclick: () => {
          listError.textContent = ctx.send('schedule-save', { schedule: { ...s, on: s.on === false } }) || '';
        } }),
        h('button', { type: 'button', class: 'quiet', text: t('Slet'), onclick: () => {
          if (!window.confirm(t('Slet planen "{title}"?', { title: s.title || s.id }))) return;
          listError.textContent = ctx.send('schedule-delete', { schedule: s.id }) || '';
        } })))));
  };

  const el = h('div', {},
    h('h2', { class: 'section-title', text: t('Andre planer') }),
    h('p', { class: 'note', text: t('Ethvert værktøj, også dine egne, kan printes af sig selv på faste tidspunkter.') }),
    warn, list, listError,
    h('h3', { class: 'sub-title', text: t('Ny plan') }),
    h('div', { class: 'tool-form' },
      h('div', { class: 'field' }, h('label', { for: 'plan-what', text: t('Hvad skal printes') }), what),
      holder,
      h('div', { class: 'field' }, h('label', { for: 'plan-time', text: t('Klokken') }), time),
      h('fieldset', { class: 'choices' }, h('legend', { text: t('Dage') }), h('div', { class: 'choice-row' }, dayBoxes)),
      h('div', { class: 'field' }, h('label', { for: 'plan-title', text: t('Navn på planen') }), title),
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
      const key = JSON.stringify(ctx.userTools().map((x) => [x.id, x.title]));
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
  const hit = missing.find((x) => x.endsWith(`/${topic}`));
  if (!hit) return null;
  return h('p', { class: 'warning' }, t('Brokeren lader ikke hjemmesiden læse {topic}. Tilføj en regel i EMQX-konsollen under ', { topic: hit }),
    h('em', { text: t('Access Control → Client Authorization') }),
    t(': web må abonnere på {topic}, og printer må publicere på det. Se docs/mqtt.md.', { topic: hit }));
}

// ---- About (no tools yet) ------------------------------------------------------------

export function mineView(ctx) {
  const list = h('ul', { class: 'schedule-list' });
  const warn = h('div');
  const render = () => {
    warn.replaceChildren(...[topicsWarning(ctx, 'tools')].filter(Boolean));
    const tools = ctx.userTools();
    list.replaceChildren(...(tools.length ? tools.map((x) => h('li', {},
      h('div', { class: 'schedule-text' }, h('a', { href: `#/mine/${x.id}`, text: x.title }),
        h('span', { class: 'quiet-text', text: x.summary || (x.fields?.length ? t('{n} felter', { n: x.fields.length }) : t('Uden felter')) })),
      h('div', { class: 'actions' }, h('a', { class: 'button-link', href: `#/edit/${x.id}`, text: t('Rediger') }))))
      : [h('li', { class: 'empty-line', text: t('Du har ingen endnu.') })]));
  };
  return {
    el: h('section', { class: 'view' },
      pageHead(t('Mine værktøjer'), t('Værktøjer, du selv har lavet eller tilpasset. De gemmes på printeren, så alle, der bruger den, ser dem.')),
      warn, list,
      h('div', { class: 'actions' }, h('a', { class: 'button-link primary', href: '#/new', text: t('Nyt værktøj') }))),
    title: t('Mine værktøjer'),
    shown: render,
    update: render,
  };
}
