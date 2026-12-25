# tool/1: your own tools

A tool is a small form and a job template. The website draws the form;
filling it in and pressing Print turns the template into an ordinary job (the
same jobs as in [mqtt.md](mqtt.md)) with your values put in. Tools are kept on
the printer, so schedules can print them with no browser open, and anyone with
access to the printer sees the same tools.

```json
{
  "tool": 1,
  "id": "indkob",
  "title": "Indkøbsseddel",
  "summary": "Faste varer og dagens ekstra.",
  "button": "Print sedlen",
  "fields": [
    { "name": "store", "type": "choice", "label": "Butik",
      "options": [ { "value": "netto", "label": "Netto" }, { "value": "irma", "label": "Irma" } ] },
    { "name": "items", "type": "list", "label": "Varer", "default": ["Mælk", "Rugbrød"] },
    { "name": "note", "type": "text", "label": "Note", "placeholder": "Valgfri" },
    { "name": "sudoku", "type": "toggle", "label": "Med en sudoku" }
  ],
  "job": { "kind": "doc", "doc": { "v": 1, "blocks": [
    { "t": "title", "text": "Indkøb: {{store}}" },
    { "t": "check", "items": "{{items}}" },
    { "t": "text", "text": "{{note}}", "if": "note" },
    { "t": "sudoku", "level": "easy", "if": "sudoku" }
  ] } }
}
```

## The tool

| Key | | |
| --- | --- | --- |
| `tool` | required | `1` |
| `id` | required | 1-24 of `a-z`, `0-9`, `-` (not first). Saving a tool with an id that exists replaces it. |
| `title` | required | Shown in the menu and on the page, up to 63 bytes. |
| `summary` | | One or two sentences under the title, up to 300 bytes. |
| `button` | | The print button's text, up to 40 bytes (default "Print"). |
| `fields` | | Up to 16 fields, see below. A tool without fields is a preset: `{"kind":"sudoku","level":"hard"}` saved as "Svær sudoku". |
| `job` | required | A job template: an object with a `kind` that prints (`text`, `sudoku`, `crossword`, `chess`, `quote`, `news`, `morning`, `monster`, `doc`) and that kind's keys. |

Other keys are ignored. The printer refuses a tool unless its job, filled in
with the default values, is a job it would print, so a saved tool always prints.
At most 16 KB per tool, 50 tools and 64 KB in all.

## Fields

Every field has `name` (`a-z`, `0-9`, `_`, starting with a letter, up to 24),
`type`, `label` (up to 80 bytes) and optionally `default`, `hint` and
`placeholder`.

| `type` | Value | Without `default` | Extra keys |
| --- | --- | --- | --- |
| `text` | a line of text | `""` | `maxLength` (1-2048, default 200) |
| `textarea` | text with line breaks | `""` | `maxLength` (default 2048) |
| `list` | a list of lines (up to 50, 120 bytes each); the website shows one per line | `[]` | |
| `number` | a whole number | `0`, or `min`/`max` if 0 is outside | `min`, `max` |
| `choice` | one of `options` | the first option | `options`: strings, or `{ "value", "label" }` |
| `multi` | any of `options` | `[]` | `options` |
| `toggle` | `true` / `false` | `false` | |

## Putting the values in

In the `job` (and only there):

- A string that is exactly `"{{name}}"` becomes the value itself: a list or
  multi becomes an array, a number a number, a toggle `true`/`false`. So
  `"items": "{{items}}"` gives `"items": ["Mælk", "Rugbrød"]`.
- `{{name}}` inside longer text becomes the value as text: a list or multi
  joined with ", ", a choice as its label, a toggle as "ja" / "nej".
- An array element that is an object with `"if": "name"` is kept only when the
  value is set (non-empty text or list, `true`, non-zero); `"if": "!name"` keeps
  it only when it isn't. The `if` key itself is left out of the job.
- Braces that aren't a field (`{{ x }}`, `{date}`) are left as they are; the
  printer fills in `{date}`, `{time}`, `{weekday}` and `{year}` when it prints.

## Over MQTT

| Job | Message |
| --- | --- |
| Save a tool | `{"id":"t1","kind":"tool-save","tool":{ ...the tool... }}` → result `saved` or `rejected` (with the reason in `detail`) |
| Delete a tool | `{"id":"t2","kind":"tool-delete","tool":"indkob"}` → `saved` or `rejected` |
| Print a tool | `{"id":"t3","kind":"tool","tool":"indkob","values":{"store":"irma","items":["Æbler"]}}` → the usual `queued` / `printed` (`values` optional; missing ones take their default) |

The printer keeps the tools retained on `<prefix>/tools`:
`{"tools":[ ...every tool as saved... ]}`, published after each change and on
connecting.

The website's preview fills tools in with the same code (firmware `lib/Tools`,
compiled to WebAssembly), so what it shows is what prints.
