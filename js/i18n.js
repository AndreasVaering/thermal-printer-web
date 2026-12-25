// The page's languages. Texts are written in Danish in the code and wrapped in
// t(); each other language is a dictionary from the Danish text to its own
// (js/lang/<code>.js). A text missing from a dictionary shows in Danish, so a
// new language can be added a bit at a time. To add one: copy js/lang/en.js,
// translate the values, and add it to LANGUAGES and DICTIONARIES below.
//
// Placeholders: t('Opdateret til {version}', { version }) -> "Updated to v1.2".

import EN from './lang/en.js';

export const LANGUAGES = [
  { code: 'da', name: 'Dansk' },
  { code: 'en', name: 'English' },
];

const DICTIONARIES = { en: EN };
const STORE_KEY = 'thermal-printer-web.lang';

let current = 'da';
const listeners = new Set();

export function language() {
  return current;
}

export function t(text, vars) {
  const s = current === 'da' ? text : DICTIONARIES[current]?.[text] ?? text;
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

// The language to start in: the one chosen before, else the browser's
// (Danish for da/nb/nn/no/sv speakers would be a guess too far: only "da").
export function initialLanguage(stored, browserLanguages = []) {
  if (LANGUAGES.some((l) => l.code === stored)) return stored;
  for (const tag of browserLanguages) {
    const code = String(tag).toLowerCase().split('-')[0];
    if (LANGUAGES.some((l) => l.code === code)) return code;
  }
  return 'en';
}

export function setLanguage(code, { save = true } = {}) {
  if (!LANGUAGES.some((l) => l.code === code)) return;
  current = code;
  if (save) {
    try {
      localStorage.setItem(STORE_KEY, code);
    } catch {
      /* private browsing: only for this visit */
    }
  }
  if (typeof document !== 'undefined') document.documentElement.lang = code;
  for (const fn of listeners) fn(code);
}

export function onLanguageChange(fn) {
  listeners.add(fn);
}

// Called once by the page before it draws anything.
export function startLanguage() {
  let stored = null;
  try {
    stored = localStorage.getItem(STORE_KEY);
  } catch {
    stored = null;
  }
  const browser = typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : [];
  setLanguage(initialLanguage(stored, browser), { save: false });
}

// Dates and numbers in the page's language.
export function locale() {
  return current === 'da' ? 'da-DK' : current === 'en' ? 'en-GB' : current;
}
