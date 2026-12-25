# thermal-printer-web

Website for the [ESP32 thermal printer](https://github.com/AndreasVaering/ESP32-Thermal-Printer):
print monster name tags, sudoku, chess puzzles and messages from anywhere, update its firmware, and see whether the
printer is ready. A static page on GitHub Pages that talks to the printer
through the MQTT broker (EMQX Serverless) over a secure WebSocket. No server of
its own.

## Use it
1. Open the site (GitHub Pages address of this repo).
2. **Forbindelse** (in the menu): the broker address (from the EMQX deployment's
   Overview page), user `web` and its password, topic prefix `thermal-printer`.
   Tick *Husk på denne enhed* to stay logged in on that phone or computer.
3. The menu on the left lists the tools (message, morning paper, news, quote,
   sudoku, crossword, chess, monster name tag, print document) and the pages:
   **Planer** (when the morning paper prints and what's in it), **Integrationer**,
   **Forbindelse** and **Printeren** (status, firmware updates).
4. **Mine værktøjer**: save a standard tool with your choices ("Svær sudoku"),
   or build your own: fields and a job template (format in
   [docs/tool.md](docs/tool.md)). Tools are kept on the printer, so everyone
   using it sees them and schedules can print them. **Planer** schedules any
   tool, yours too ([docs/schedule.md](docs/schedule.md)).
5. **Lav med Claude** (optional): describe a tool in your own words and
   Claude builds it. You need your own Anthropic API key
   ([console.anthropic.com](https://console.anthropic.com/settings/keys)); it
   is kept in this browser (this tab only, unless you tick *Husk*) and sent
   only to Anthropic's API, with what you write and the format docs. Claude's
   proposals are checked with the printer's own code before you see them; you
   look at the preview and decide whether to save. "Ret med Claude" on a tool
   changes an existing one.
6. The printer on the right shows its state and a receipt of what you printed.
   Its light copies the board's LED: green breath = ready, blue pulse =
   printing, red blink = paper out / cover open / no answer, grey = offline.

Tip: a bookmark like `…/#host=<broker address>` fills in the address on a new
device (the password is never put in the address).

At home you can also use the printer's own page at http://printer.local.

## How it works
- `js/app.js` connects with [MQTT.js](https://github.com/mqttjs/MQTT.js)
  (`vendor/mqtt.esm.js`, v5.18.1, MIT) to `wss://<broker>:8084/mqtt`,
  subscribes to `<prefix>/status` (retained) and `<prefix>/result`, and
  publishes jobs on `<prefix>/job`. Message format: `docs/mqtt.md` in the
  firmware repo.
- `js/lib.js` holds the logic (jobs, results, what the page shows) and is
  tested with `npm test` (Node 22, no dependencies).
- The preview on the printer's paper is the firmware's own drawing code:
  `lib/Preview` in the firmware repo, compiled to `vendor/printer-preview.wasm`
  by its `tools/wasm/build.sh` (its CI uploads the file as the
  `printer-preview-wasm` artifact). When printed content changes there, copy the
  new file here. `js/preview.js` loads it; it only draws into its own memory.
  News headlines and Lichess's puzzle show placeholders: the printer fetches
  those when it prints.
- `js/chat.js`: the chat. Calls `https://api.anthropic.com/v1/messages` from
  the browser (header `anthropic-dangerous-direct-browser-access`) with the
  user's key, the format docs from `docs/` as a cached system prompt, and one
  function, `propose_tool`. A refused proposal goes back to Claude with the
  printer's reason, automatically. Note: on GitHub Pages every repo of an
  account shares one origin (`<user>.github.io`), so a remembered key is
  readable by your other Pages sites; host the site on its own domain if that
  matters to you.
- `js/mine.js`: your own tools (page, editor) and schedules. The printer keeps
  them and publishes them retained on `<prefix>/tools` and `<prefix>/schedules`;
  the editor checks a tool with the printer's own code (`tp_check_tool`) before
  it's sent. `docs/tool.md` and `docs/schedule.md` are copies of the firmware's.
- `js/tools.js` describes the standard tools as data (fields and the job they
  send); `js/views.js` turns that into forms and builds the other pages. User-made
  tools (`tool/1`) will use the same description.
- The text on the paper uses the printer's own font, Spleen 12x24 (BSD-2,
  `fonts/SPLEEN-LICENSE`), converted pixel for pixel by `tools/build_font.py`.
  Interface text: Atkinson Hyperlegible Next (OFL,
  `fonts/ATKINSON-HYPERLEGIBLE-NEXT-LICENSE`, latin subset from Fontsource).

## Security
- The broker login is typed into the page and kept only in that browser
  (`localStorage`, or for the tab only without *Husk*). Nothing secret is in
  this repo.
- The `web` login may only publish jobs and read status/results; the broker
  refuses everything else. The printer rate-limits jobs (3 at once, then one
  per 15 s).
- If a device with the login is lost: change the `web` password in the EMQX
  console.
- The page has a strict Content Security Policy: it loads nothing from other
  sites and only connects to `wss:` addresses.

## Installing firmware from the browser

*Installer firmware* in the menu puts the firmware on a printer over USB
(ESP Web Tools over Web Serial; Chrome or Edge on a computer). The site's deploy
(`.github/workflows/pages.yml`) copies `firmware.factory.bin` from the stable
release (the newest non-pre-release, made by the firmware repo's `promote.yml`)
into `firmware/` and writes `firmware/manifest.json`
(`scripts/install-manifest.mjs`); promoting a release redeploys the site.
GitHub's release downloads can't be fetched by a web page, so the image has to
be part of the site. Installing erases the printer's settings.

## Languages

The page is in Danish and English: it starts in your browser's language
(Danish for `da`, otherwise English), and the choice at the foot of the menu is
remembered on the device. The texts are written in Danish in the code, wrapped
in `t()` (`js/i18n.js`); `js/lang/en.js` maps each Danish text to English. To
add a language, copy `js/lang/en.js`, translate the values and add it to
`LANGUAGES` and `DICTIONARIES` in `js/i18n.js`; a text you haven't translated
yet shows in Danish. `test/i18n.test.mjs` fails when a text on the page has no
English version. What the printer prints (puzzles, the morning paper) is set by
the firmware, not by this switch.

## Develop
```sh
npm test                    # logic tests
python3 -m http.server 8000 # then open http://localhost:8000
```
Publishing: merge to `main`; `.github/workflows/pages.yml` deploys it.

## License

The website's code is [MIT](LICENSE); `docs/` (copies of the firmware's format
docs) is [CC BY 4.0](docs/LICENSE). Parts by others keep their licenses:
MQTT.js (MIT, `vendor/MQTT-LICENSE.md`), ESP Web Tools (Apache-2.0,
`vendor/esp-web-tools/LICENSE`), Spleen font (BSD-2,
`fonts/SPLEEN-LICENSE`), Atkinson Hyperlegible Next (OFL,
`fonts/ATKINSON-HYPERLEGIBLE-NEXT-LICENSE`). `vendor/printer-preview.wasm` is
built from the firmware repository (MIT, with its third-party parts). Copyright
2026 Andreas Vaering and contributors.
