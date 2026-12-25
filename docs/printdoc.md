# printdoc/1 — the print document format

A print document is JSON: a version and a list of blocks, printed top to
bottom. The printer checks the whole document before it prints anything; a
mistake comes back with the block number and what's wrong. ADR 0019 explains
why the format looks like this. The code is `lib/Doc` (`PrintDoc.h` is the
reference), the examples `tools/host/docs/*.json` (previews: `doc`, `doc2`).

```json
{"v":1, "blocks":[
  {"t":"title", "text":"Indkøbsliste"},
  {"t":"check", "items":["Mælk","Rugbrød"]}
]}
```

## Sending one

| From | How |
| --- | --- |
| MQTT (the website) | `{"id":"b1","kind":"doc","doc":{"v":1,"blocks":[...]}}` on `<prefix>/job`; result `queued`, then `printed`, or `rejected` with the reason |
| The printer's own page | `POST http://printer.local/print/doc` with the document as the body |
| Console | `doc {"v":1,"blocks":[...]}` on one line (up to 1000 characters) |

Limits: 64 KB per document, 200 blocks, 4 KB per text. One document waits at
a time; a second one while it's waiting gets `busy`.

## Blocks

Common values: `size` is `s` (8x16 dots, 48 characters a line), `m` (12x24,
32 a line, the default), `l` (16x32, 24 a line) or `xl` (32x64, 12 a line).
`align` is `left`, `center` or `right`. All text is UTF-8; the fonts cover
Latin-1 (æøå, é, ü...), other characters print as `?`.

| Block | Keys | Notes |
| --- | --- | --- |
| `title` | `text`, `size`, `align` (center), `bold` | `xl` unless a word is longer than 12 characters, then `l` |
| `text` | `text`, `size`, `align`, `bold` | wraps on spaces; `\n` starts a new line |
| `rule` | `style`: `solid`, `dotted`, `dashed`, `double` | |
| `space` | `dots` (1–400, default 16) | 8 dots = 1 mm |
| `list` | `items` (1–100 texts), `numbered`, `size` | `-` or `1.` in front, wrapped lines indented |
| `check` | `items`, `size` | a box to tick in front of each |
| `columns` | `left`, `right`, `dots` (true), `size`, `bold` | right text at the right edge, dotted leader between |
| `image` | `w` (1–384), `h` (1–4000), `data`, `align` (center) | `data`: Base64 of the dots, row by row, MSB first, each row padded to whole bytes, 1 = black |
| `grid` | `rows`, `cols` (1–30), `cells`, `cell`, `thick`, `numbers` | see below |
| `draw` | `h` (1–1500), `shapes` (up to 500) | see below |
| `qr` | `data` (1–1000 bytes), `ecc`, `size`, `caption` | a QR code, centred; `ecc` `low`, `medium` (default), `quartile` or `high`; `size` dots per module (1–10, default as big as fits in ¾ of the width); placeholders work in `data` |
| `sudoku` | `level` (`easy`, `medium`, `hard`), `answers` (true) | today's sudoku as on its own page, with yesterday's answers |
| `crossword` | `level` | today's Danish crossword with yesterday's answers |
| `chess` | `level` | today's built-in chess puzzle |
| `quote` | `lang` (`da`, `en`; default: the day's) | the quote of the day, without a heading |
| `news` | `source` (as in news jobs), `items` (1–6, default 3), `lines` (0–6, default 2) | headlines fetched just before printing; no `source`: the printer's `news-sources` |

### grid

Squares for sudoku, crosswords, bingo, calendars. `cells` is one text per row,
one character per cell: `#` black, `%` grey, `.` or space empty, anything else
is printed in the cell. `cell` is the cell size in dots (12–120; default fits
the width, at most 48), `thick` draws a heavy line every N cells (3 for
sudoku), `numbers` puts small numbers in cell corners: `[[row, col, n], ...]`
(rows and columns from 0).

### draw

A drawing area `h` dots tall and 384 wide; (0,0) is the top left. Each shape
is an object with one of:

| Shape | Value |
| --- | --- |
| `line` | `[x1, y1, x2, y2]` |
| `rect` | `[x, y, w, h]` |
| `circle` | `[x, y, r]` (centre and radius) |
| `ellipse` | `[x, y, rx, ry]` |
| `tri` | `[x1, y1, x2, y2, x3, y3]` |
| `text` | `[x, y]` with `"s"` the text (and `size`, `bold`) |

and optionally `fill` (true: solid) and `w` (line width 1–10, default 2).
Shapes are drawn in order; parts outside the area are cut off.

## Placeholders

In any text: `{date}` (torsdag 24. december 2026), `{weekday}` (torsdag),
`{time}` (07.05) and `{year}`, filled in when it prints, so a saved document
prints today's date on a schedule. Without a set clock they print empty.

## Pictures

The printer prints black and white dots only. The website turns a photo into
an `image` block in the browser: scaled to at most 384 dots wide, grey, then
dithered, with a preview of exactly what prints. Avoid large solid black
areas: on this paper they bleed (CLAUDE.md).

## Versions

`"v":1` is this format. Keys a block doesn't know are ignored, so a later
version can add keys without breaking older printers; a new block type is an
error on printers that don't know it. `qr`, `sudoku`, `crossword`, `chess`,
`quote` and `news` came in firmware v0.6 (older printers reject them).

Without a set clock, the puzzle blocks print a random practice puzzle and
the quote block a random quote. The puzzle blocks are whole pages (title,
grid, answers); inside a document they're followed by a short gap instead of
the tear-off feed.
