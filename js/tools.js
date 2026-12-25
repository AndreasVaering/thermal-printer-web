// The standard tools: what each one asks for and which job it sends. Plain
// data, read by the form renderer in views.js, so a tool is described, not
// programmed. This is where user-made tools (tool/1) will plug in later.
// No DOM here: test/tools.test.mjs checks every tool builds a valid job.

import { t } from './i18n.js';
import { NEWS_NAMES, NEWS_SOURCES, describeMorningParts } from './lib.js';

const LEVEL = {
  name: 'level',
  type: 'choice',
  label: 'Sværhed',
  options: [
    { value: 'easy', label: 'Let' },
    { value: 'medium', label: 'Mellem' },
    { value: 'hard', label: 'Svær' },
  ],
  default: 'medium',
};

export const EXAMPLE_DOC = `{
  "v": 1,
  "blocks": [
    { "t": "title", "text": "Indkøb" },
    { "t": "text", "text": "{date} kl. {time}" },
    { "t": "check", "items": ["Mælk", "Rugbrød", "Æbler"] },
    { "t": "rule" },
    { "t": "qr", "data": "https://dr.dk", "caption": "DR" }
  ]
}`;

// Texts are in Danish; the pages show them through t() (js/i18n.js).
// Field types: text, textarea, json (a document), choice (one of), multi (any of).
// `fromStatus(status)` gives a starting value from what the printer reports.
export const STANDARD_TOOLS = [
  {
    id: 'text',
    kind: 'text',
    title: 'Besked',
    summary: 'Printes, som du skriver den, i printerens egen skrift. Æ, ø og å virker.',
    button: 'Print besked',
    fields: [{ name: 'text', type: 'textarea', label: 'Tekst', rows: 7, maxBytes: 2048, clearAfter: true }],
  },
  {
    id: 'morning',
    kind: 'morning',
    title: 'Morgenavis',
    summary: 'Morgenavisen nu, med det indhold der er valgt under Planer.',
    button: 'Print morgenavis',
    fields: [],
    note: (status) => {
      const parts = describeMorningParts(status?.morning_parts);
      if (!parts) return '';
      const when = status?.morning_time && status.morning_time !== 'off'
        ? t('Den printes også selv kl. {time}.', { time: status.morning_time }) : t('Den printes ikke af sig selv endnu.');
      return t('Indhold: {parts}. {when}', { parts, when });
    },
  },
  {
    id: 'news',
    kind: 'news',
    title: 'Nyheder',
    summary: 'Overskrifter og korte resuméer, hentet lige nu.',
    button: 'Print nyheder',
    fields: [
      {
        name: 'source',
        type: 'multi',
        label: 'Kilder',
        options: NEWS_SOURCES.map((value) => ({ value, label: NEWS_NAMES[value] })),
        default: ['dr', 'bbc'],
        fromStatus: (status) => (status?.news_sources ? status.news_sources.split(',') : null),
        hint: 'Uden flueben bruger printeren sine egne kilder.',
      },
    ],
  },
  {
    id: 'quote',
    kind: 'quote',
    title: 'Citat',
    summary: 'Dagens citat. Dansk og engelsk skiftes dag for dag.',
    button: 'Print citat',
    fields: [
      {
        name: 'lang',
        type: 'choice',
        label: 'Sprog',
        options: [
          { value: '', label: 'Dagens' },
          { value: 'da', label: 'Dansk' },
          { value: 'en', label: 'Engelsk' },
        ],
        default: '',
      },
    ],
  },
  {
    id: 'sudoku',
    kind: 'sudoku',
    title: 'Sudoku',
    summary: 'Dagens opgave, med løsningen på gårsdagens nederst.',
    button: 'Print sudoku',
    fields: [LEVEL],
  },
  {
    id: 'crossword',
    kind: 'crossword',
    title: 'Krydsord',
    summary: 'Dagens danske minikrydsord, med gårsdagens løsning.',
    button: 'Print krydsord',
    fields: [LEVEL],
  },
  {
    id: 'chess',
    kind: 'chess',
    title: 'Skakopgave',
    summary: 'Dagens opgave med gårsdagens løsning, eller Lichess\' dagens opgave.',
    button: 'Print skakopgave',
    fields: [
      {
        name: 'source',
        type: 'choice',
        label: 'Opgave',
        options: [
          { value: 'builtin', label: 'Indbygget' },
          { value: 'lichess', label: 'Lichess' },
        ],
        default: 'builtin',
      },
      { ...LEVEL, disabledWhen: { source: 'lichess' }, hint: 'Lichess har én opgave om dagen, uden sværhed.' },
    ],
  },
  {
    id: 'monster',
    kind: 'monster',
    title: 'Monster-navneskilt',
    summary: 'Et tilfældigt monster med navn, alder, livret og superkraft. Det, du ser, er det, der printes.',
    button: 'Print monster',
    seed: { button: 'Et andet monster' },
    fields: [
      {
        name: 'name', type: 'text', label: 'Navn', placeholder: 'Tomt giver et tilfældigt navn',
        maxBytes: 24, clearAfter: true,
      },
    ],
  },
  {
    id: 'doc',
    kind: 'doc',
    title: 'Printdokument',
    summary: 'Dit eget layout: overskrifter, tekst, lister, tjeklister, gitre, tegninger, billeder og QR-koder.',
    button: 'Print dokument',
    fields: [
      {
        name: 'doc', type: 'json', label: 'Dokument (printdoc/1)', rows: 16, default: EXAMPLE_DOC, translateDefault: true,
        hint: 'Formatet står i docs/printdoc.md i firmware-repoet. {date}, {time} og {weekday} udfyldes af printeren.',
      },
    ],
  },
];

export function findTool(id) {
  return STANDARD_TOOLS.find((x) => x.id === id) ?? null;
}

// Starting values for a tool's form. Without a default, the same as the
// printer's (firmware lib/Tools): "" / [] / false / the first option / 0 (or
// the range's end nearest 0).
export function initialValues(tool, status = null) {
  const values = {};
  for (const f of tool.fields) {
    const fromStatus = f.fromStatus?.(status);
    if (fromStatus) values[f.name] = fromStatus;
    else if (f.translateDefault) values[f.name] = t(f.default);
    else if (f.default !== undefined) values[f.name] = Array.isArray(f.default) ? [...f.default] : f.default;
    else if (f.type === 'list' || f.type === 'multi') values[f.name] = [];
    else if (f.type === 'toggle') values[f.name] = false;
    else if (f.type === 'choice') values[f.name] = f.options?.[0]?.value ?? '';
    else if (f.type === 'number') values[f.name] = f.min > 0 ? f.min : (f.max < 0 ? f.max : 0);
    else values[f.name] = '';
  }
  return values;
}

// A user-made tool (tool/1, firmware docs/tool.md) as a tool for the form
// renderer. Its job is a "tool" job: the printer fills the template in.
export function fromDefinition(def) {
  const fields = (def.fields ?? []).map((f) => {
    const field = { name: f.name, type: f.type, label: f.label, hint: f.hint, placeholder: f.placeholder,
      min: f.min, max: f.max, maxBytes: f.maxLength };
    if (f.options) {
      field.options = f.options.map((o) => (typeof o === 'string' ? { value: o, label: o } : { value: o.value, label: o.label ?? o.value }));
    }
    if (f.default !== undefined) field.default = f.default;
    if (f.type === 'text' && !field.maxBytes) field.maxBytes = 200;
    if (f.type === 'textarea') field.rows = 5;
    return field;
  });
  return {
    id: def.id,
    kind: 'tool',
    user: true,
    title: def.title,
    summary: def.summary ?? '',
    button: def.button || 'Print',
    fields,
    definition: def,
    wrap: (values) => ({ tool: def.id, values }),
  };
}

// A preset: a standard tool with its values fixed, saved as a tool/1 without fields.
export function presetDefinition(id, title, kind, job) {
  const { id: _drop, ...rest } = job;
  return { tool: 1, id, title, summary: '', job: { ...rest, kind } };
}

// An example to start from in the editor.
export const EXAMPLE_TOOL = `{
  "tool": 1,
  "id": "indkob",
  "title": "Indkøbsseddel",
  "summary": "Faste varer, dagens ekstra og en note.",
  "button": "Print sedlen",
  "fields": [
    { "name": "items", "type": "list", "label": "Varer", "default": ["Mælk", "Rugbrød", "Æbler"] },
    { "name": "note", "type": "text", "label": "Note", "placeholder": "Valgfri" },
    { "name": "sudoku", "type": "toggle", "label": "Med en sudoku" }
  ],
  "job": { "kind": "doc", "doc": { "v": 1, "blocks": [
    { "t": "title", "text": "Indkøb" },
    { "t": "text", "text": "{date}" },
    { "t": "check", "items": "{{items}}" },
    { "t": "text", "text": "Note: {{note}}", "if": "note" },
    { "t": "sudoku", "level": "easy", "if": "sudoku" }
  ] } }
}`;

// Whether a field is switched off by another field's value.
export function fieldDisabled(field, values) {
  if (!field.disabledWhen) return false;
  return Object.entries(field.disabledWhen).every(([name, value]) => values[name] === value);
}
