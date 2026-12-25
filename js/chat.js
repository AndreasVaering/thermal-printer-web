// The chat: Claude makes or changes your tools. The site talks to Anthropic's
// API straight from the browser with your own API key, kept in this browser
// only. Claude proposes a tool by calling propose_tool; the site checks it
// with the printer's own code (tp_check_tool) and sends the reason back if
// the printer would refuse it, so Claude can fix it before you see it. You
// look at the preview on the printer's paper and decide whether to save.

import { parseToolText } from './lib.js';
import { h } from './views.js';

import { LANGUAGES, language, t } from './i18n.js';

const STORE_KEY = 'thermal-printer-web.claude';
const API_URL = 'https://api.anthropic.com/v1/messages';
export const MODELS = [
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5 (anbefalet)' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5 (grundigst)' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5 (hurtigst, billigst)' },
];
const MAX_ROUNDS = 4;  // tool calls answered automatically before handing back to you

// ---- Settings: the key stays in this browser ---------------------------------------

export function loadClaudeSettings() {
  try {
    const raw = localStorage.getItem(STORE_KEY) || sessionStorage.getItem(STORE_KEY);
    const s = raw ? JSON.parse(raw) : {};
    return { key: s.key ?? '', model: s.model ?? MODELS[0].id, remember: Boolean(s.remember) };
  } catch {
    return { key: '', model: MODELS[0].id, remember: false };
  }
}

export function saveClaudeSettings(s) {
  try {
    localStorage.removeItem(STORE_KEY);
    sessionStorage.removeItem(STORE_KEY);
    if (s.key) (s.remember ? localStorage : sessionStorage).setItem(STORE_KEY, JSON.stringify(s));
  } catch {
    /* private browsing: memory only */
  }
}

// ---- What Claude is told ------------------------------------------------------------

let specs = null;  // the format docs, fetched from this site (copies of the firmware's)

async function loadSpecs() {
  if (!specs) {
    const get = (p) => fetch(p).then((r) => (r.ok ? r.text() : '')).catch(() => '');
    const [tool, printdoc] = await Promise.all([get('docs/tool.md'), get('docs/printdoc.md')]);
    specs = { tool, printdoc };
  }
  return specs;
}

export function systemPrompt({ tool, printdoc }, { tools = [], editing = null, lang = 'da' } = {}) {
  const pageLanguage = LANGUAGES.find((l) => l.code === lang)?.name ?? 'Dansk';
  const list = tools.length ? tools.map((x) => `- ${x.id}: ${x.title}`).join('\n') : '(none yet)';
  return `You help the owner of a small Wi-Fi thermal printer make their own "tools". The printer prints on 58 mm paper, 384 dots wide, black only. A tool is a small form plus a job template in the tool/1 format below; the website draws the form, and the printer fills the values into the template when it prints. Tools are saved on the printer and can be put on a schedule.

How to work:
- Reply in the language the user writes in; the website is shown in ${pageLanguage}, so use that when in doubt. Keep replies short and friendly; the user is not a programmer, so don't show JSON unless they ask.
- When you have a tool ready, or a change to one, call propose_tool with the complete definition. The website checks it with the printer's own code. If it's refused, you get the reason: fix it and call propose_tool again. When it's accepted, the user sees a preview on the printer's paper and decides whether to save it.
- Ask a short question first only if the request is really unclear; otherwise make a sensible first version and offer to adjust it.
- Labels, titles and printed text in the user's language (the printer's own fonts print Latin-1: æøå, é, ü and so on). Ids: lowercase a-z, 0-9 and -, short (like "indkob"). To change an existing tool, keep its id.
- Prefer "doc" jobs (printdoc/1) for custom layouts. Make fields only for what the user will want to change each time; fixed things go straight into the template. Give fields good defaults: the preview shows the defaults.
- Paper is narrow: 32 characters per line in the normal text size. Titles should be short. Use "check" blocks for checklists, "columns" for two-column lists, "grid" for tables, "qr" for links.
- The printer fills in {date}, {time}, {weekday} and {year} when it prints (single braces). {{name}} (double braces) is a field.
- Job kinds a tool can make: text {text}; sudoku {level: easy|medium|hard}; crossword {level}; chess {level, source: builtin|lichess}; quote {lang: da|en}; news {source: "dr,bbc" (dr, politiken, berlingske, bbc)}; morning {}; monster {name, seed}; doc {doc: a printdoc/1 document}. A doc can also contain sudoku, crossword, chess, quote and news blocks.

The user's tools on the printer:
${list}
${editing ? `\nThe user wants to change this tool (keep its id unless they ask otherwise):\n${JSON.stringify(editing, null, 2)}\n` : ''}
<tool_format>
${tool}
</tool_format>

<printdoc_format>
${printdoc}
</printdoc_format>`;
}

const PROPOSE_TOOL = {
  name: 'propose_tool',
  description: 'Show the user a tool (tool/1 definition) with a preview on the printer\'s paper. The website checks it with the printer\'s own code first; if the printer would refuse it, the reason comes back as an error.',
  input_schema: {
    type: 'object',
    properties: {
      tool: { type: 'object', description: 'The complete tool/1 definition: {"tool":1,"id":...,"title":...,"fields":[...],"job":{...}}' },
      note: { type: 'string', description: 'One short sentence for the user about this version, in their language.' },
    },
    required: ['tool'],
  },
};

// ---- Talking to the API ---------------------------------------------------------------

export class ChatError extends Error {}

async function callClaude(settings, system, messages) {
  let res;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': settings.key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: settings.model,
        max_tokens: 8000,
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        tools: [PROPOSE_TOOL],
        messages,
      }),
    });
  } catch {
    throw new ChatError(t('Kunne ikke nå Claude. Er du på nettet?'));
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  if (res.ok && body) return body;
  const detail = body?.error?.message ?? '';
  if (res.status === 401) throw new ChatError(t('API-nøglen virker ikke. Tjek den under indstillingerne herunder.'));
  if (res.status === 403) throw new ChatError(`${t('Nøglen må ikke bruge den model.')} ${detail}`);
  if (res.status === 404) throw new ChatError(`${t('Modellen findes ikke. Vælg en anden.')} ${detail}`);
  if (res.status === 429) throw new ChatError(t('For mange forespørgsler lige nu. Vent et øjeblik.'));
  if (res.status === 529 || res.status >= 500) throw new ChatError(t('Claude er overbelastet lige nu. Prøv igen om lidt.'));
  throw new ChatError(`${t('Claude svarede med en fejl ({status}).', { status: res.status })} ${detail}`);
}

// ---- The page -----------------------------------------------------------------------

// The conversation survives moving between pages (not reloading the page).
let conversation = { messages: [], items: [], editing: null };

// A few lines of text with paragraphs, "- " lists and `code`; no HTML from the model.
function renderText(text) {
  const out = [];
  for (const block of text.trim().split(/\n{2,}/)) {
    const lines = block.split('\n');
    const inline = (line) => line.split(/(`[^`]+`)/).map((part) => (part.startsWith('`') && part.endsWith('`') && part.length > 2
      ? h('code', { text: part.slice(1, -1) }) : part.replace(/\*\*/g, '')));
    if (lines.every((l) => /^\s*[-*] /.test(l))) {
      out.push(h('ul', {}, lines.map((l) => h('li', {}, inline(l.replace(/^\s*[-*] /, ''))))));
    } else {
      out.push(h('p', {}, lines.flatMap((l, i) => (i ? [h('br'), ...inline(l)] : inline(l)))));
    }
  }
  return out;
}

export function chatView(ctx, editId = '') {
  let settings = loadClaudeSettings();
  const editing = editId ? ctx.userTools().find((x) => x.id === editId) ?? null : null;
  if (editing && conversation.editing?.id !== editing.id) conversation = { messages: [], items: [], editing };
  if (!editing && conversation.editing) conversation = { messages: [], items: [], editing: null };

  const log = h('div', { class: 'chat-log', 'aria-live': 'polite' });
  const input = h('textarea', { rows: 3, class: 'chat-input', id: 'chat-input',
    placeholder: editing ? t('Fx "Tilføj et felt til butik"') : t('Fx "En huskeseddel til børnene med dagens ret og hvem der rydder op"') });
  const send = h('button', { type: 'submit', class: 'print', text: t('Send') });
  const error = h('p', { class: 'form-error', role: 'alert' });
  let busy = false;

  const card = (item) => {
    const def = item.tool;
    const saveBtn = h('button', { type: 'button', class: 'print', text: t('Gem på printeren'), 'data-print': '', onclick: () => {
      const err = ctx.send('tool-save', { tool: def });
      if (err) error.textContent = err;
      else ctx.afterSave(def.id);
    } });
    return h('div', { class: 'tool-card' },
      h('p', { class: 'tool-card-title' }, h('strong', { text: def.title }),
        ctx.userTools().some((x) => x.id === def.id) ? h('span', { class: 'quiet-text', text: t(' (erstatter din nuværende)') }) : null),
      def.summary ? h('p', { class: 'quiet-text', text: def.summary }) : null,
      item.note ? h('p', { text: item.note }) : null,
      h('div', { class: 'actions' }, saveBtn,
        h('button', { type: 'button', class: 'quiet', text: t('Vis på papiret'), onclick: () => ctx.previewDraft(JSON.stringify(def)) }),
        h('button', { type: 'button', class: 'quiet', text: t('Åbn i editoren'), onclick: () => ctx.openDraft(JSON.stringify(def, null, 2)) })));
  };

  const draw = () => {
    const nodes = conversation.items.map((item) => {
      if (item.type === 'user') return h('div', { class: 'msg msg-user' }, renderText(item.text));
      if (item.type === 'assistant') return h('div', { class: 'msg msg-claude' }, renderText(item.text));
      if (item.type === 'tool') return card(item);
      if (item.type === 'fixing') return h('p', { class: 'msg-note', text: item.text });
      return null;
    }).filter(Boolean);
    if (busy) nodes.push(h('p', { class: 'msg-note thinking', text: t('Claude tænker…') }));
    if (!nodes.length) {
      nodes.push(h('div', { class: 'chat-empty' },
        h('p', { text: editing ? t('Fortæl, hvad der skal ændres i "{title}".', { title: editing.title })
          : t('Beskriv det værktøj, du gerne vil have. Claude laver det, og du ser det på papiret, før du gemmer.') }),
        h('ul', {}, (editing ? [t('Gør titlen større'), t('Tilføj et felt til en note'), t('Lav listen i to kolonner')]
          : [t('En indkøbsseddel med mine faste varer'), t('Ugens madplan med en linje pr. dag'), t('Et lykkehjul-lod med en tilfældig opgave til børnene')])
          .map((s) => h('li', {}, h('button', { type: 'button', class: 'suggestion', text: s, onclick: () => { input.value = s; input.focus(); } }))))));
    }
    log.replaceChildren(...nodes);
    log.lastElementChild?.scrollIntoView({ block: 'end' });
  };

  async function run() {
    const s = await loadSpecs();
    const system = systemPrompt(s, { tools: ctx.userTools(), editing, lang: language() });
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const reply = await callClaude(settings, system, conversation.messages);
      conversation.messages.push({ role: 'assistant', content: reply.content });
      const results = [];
      for (const block of reply.content ?? []) {
        if (block.type === 'text' && block.text.trim()) conversation.items.push({ type: 'assistant', text: block.text });
        if (block.type !== 'tool_use') continue;
        let def = block.input?.tool;
        let problem = '';
        if (typeof def === 'string') {
          try {
            def = parseToolText(def);
          } catch (err) {
            problem = err.message;
          }
        }
        if (!problem) {
          const why = await ctx.checkToolAsync(JSON.stringify(def));
          if (why) problem = why;
        }
        if (problem) {
          conversation.items.push({ type: 'fixing', text: t('Claude retter en fejl i forslaget…') });
          results.push({ type: 'tool_result', tool_use_id: block.id, is_error: true,
            content: `The printer would refuse this tool: ${problem}. Fix it and call propose_tool again.` });
        } else {
          conversation.items.push({ type: 'tool', tool: def, note: block.input?.note ?? '' });
          ctx.previewDraft(JSON.stringify(def));
          results.push({ type: 'tool_result', tool_use_id: block.id,
            content: 'Accepted by the printer\'s check. The user now sees it with a preview and can save it or ask for changes.' });
        }
      }
      draw();
      if (!results.length) return;
      // The answers to its calls; your next message joins this turn.
      conversation.messages.push({ role: 'user', content: results });
      if (results.every((r) => !r.is_error)) return;  // accepted: your turn
    }
  }

  const form = h('form', { class: 'chat-form', novalidate: true }, input, h('div', { class: 'actions' }, send,
    h('button', { type: 'button', class: 'quiet', text: t('Ny samtale'), onclick: () => {
      conversation = { messages: [], items: [], editing };
      error.textContent = '';
      draw();
    } })), error);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || busy) return;
    error.textContent = '';
    conversation.items.push({ type: 'user', text });
    const last = conversation.messages.at(-1);
    if (last?.role === 'user' && Array.isArray(last.content)) last.content.push({ type: 'text', text });
    else conversation.messages.push({ role: 'user', content: [{ type: 'text', text }] });
    input.value = '';
    busy = true;
    send.disabled = true;
    draw();
    try {
      await run();
    } catch (err) {
      error.textContent = err instanceof ChatError ? err.message : t('Noget gik galt: {error}', { error: err.message });
      // Leave the conversation valid: take back the message the API never answered.
      const last = conversation.messages.at(-1);
      if (last?.role === 'user' && last.content.at(-1)?.type === 'text' && last.content.at(-1).text === text) {
        last.content.pop();
        if (!last.content.length) conversation.messages.pop();
        if (conversation.items.at(-1)?.type === 'user') conversation.items.pop();
        input.value = text;
      }
    } finally {
      busy = false;
      send.disabled = false;
      draw();
    }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) form.requestSubmit();
  });

  // Key and model: asked for once, changeable below the chat.
  const keyInput = h('input', { type: 'password', id: 'claude-key', autocomplete: 'off', spellcheck: false,
    placeholder: 'sk-ant-…', value: settings.key });
  const model = h('select', { id: 'claude-model' }, MODELS.map((m) => h('option', { value: m.id, text: t(m.label), selected: m.id === settings.model })));
  const remember = h('input', { type: 'checkbox', checked: settings.remember });
  const setupError = h('p', { class: 'form-error', role: 'alert' });
  const setup = h('form', { class: 'tool-form chat-setup', novalidate: true },
    h('div', { class: 'field' }, h('label', { for: 'claude-key', text: t('Din Anthropic API-nøgle') }), keyInput,
      h('p', { class: 'hint' }, t('Lav en på '), h('a', { href: 'https://console.anthropic.com/settings/keys', target: '_blank', rel: 'noopener', text: 'console.anthropic.com' }),
        t('. Nøglen bliver i denne browser og sendes kun til Anthropic, sammen med det du skriver og formatbeskrivelsen. Det koster lidt pr. besked på din konto.'))),
    h('div', { class: 'field' }, h('label', { for: 'claude-model', text: t('Model') }), model),
    h('label', { class: 'choice' }, remember, h('span', { text: t('Husk nøglen på denne enhed') })),
    setupError,
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'print', text: t('Gem') }),
      h('button', { type: 'button', class: 'quiet', text: t('Glem nøglen'), onclick: () => {
        settings = { key: '', model: model.value, remember: false };
        saveClaudeSettings(settings);
        keyInput.value = '';
        layout();
      } })));
  setup.addEventListener('submit', (e) => {
    e.preventDefault();
    const key = keyInput.value.trim();
    if (!/^sk-ant-[\w-]{10,}$/.test(key)) { setupError.textContent = t('Det ligner ikke en Anthropic API-nøgle (sk-ant-…).'); return; }
    settings = { key, model: model.value, remember: remember.checked };
    saveClaudeSettings(settings);
    setupError.textContent = '';
    layout();
  });

  const body = h('div');
  const settingsBox = h('details', { class: 'chat-settings' }, h('summary', { text: t('Nøgle og model') }));
  const layout = () => {
    if (!settings.key) {
      body.replaceChildren(setup);
    } else {
      settingsBox.append(setup);
      body.replaceChildren(log, form, settingsBox);
      draw();
    }
  };
  layout();

  return {
    el: h('section', { class: 'view chat' },
      h('header', { class: 'view-head' },
        h('h1', { text: editing ? t('Ret {title}', { title: editing.title }) : t('Lav med Claude') }),
        h('p', { class: 'lede', text: editing ? t('Claude retter værktøjet, og du ser resultatet på papiret.')
          : t('Beskriv et værktøj med dine egne ord. Claude bygger det, printerens egen kontrol tjekker det, og du ser det på papiret.') })),
      body),
    title: editing ? t('Ret {title}', { title: editing.title }) : t('Lav med Claude'),
    shown() {
      const last = [...conversation.items].reverse().find((i) => i.type === 'tool');
      if (last) ctx.previewDraft(JSON.stringify(last.tool));
      else if (editing) ctx.previewDraft(JSON.stringify(editing));
      (settings.key ? input : keyInput).focus();
    },
    update() {},
  };
}
