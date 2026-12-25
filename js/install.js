// The install page: put the firmware on a printer over USB from the browser
// (ESP Web Tools over Web Serial: Chrome or Edge on a computer). The site's
// deploy (pages.yml) copies the stable release's full flash image into
// firmware/ with a manifest; without one, the page says so.

import { t } from './i18n.js';
import { h } from './views.js';

const MANIFEST = 'firmware/manifest.json';

// The manifest ESP Web Tools reads (also written by scripts/install-manifest.mjs).
export function installManifest(version) {
  return {
    name: 'Termoprinteren',
    version,
    new_install_prompt_erase: true,
    new_install_improv_wait_time: 0,  // the printer doesn't speak Improv: don't wait for it
    builds: [{ chipFamily: 'ESP32-S3', parts: [{ path: 'firmware.factory.bin', offset: 0 }] }],
  };
}

export function installView() {
  const where = h('div', { class: 'install-slot' }, h('p', { class: 'note', text: t('Ser efter firmware…') }));
  const steps = [
    t('Brug Chrome eller Edge på en computer (ikke telefon, ikke Safari eller Firefox).'),
    t('Sæt printerens kort i computeren med et USB-kabel, i porten mærket USB.'),
    t('Tryk på knappen herunder og vælg kortet i listen (det hedder fx "ESP32-S3", "Espressif …" eller "USB JTAG/serial debug unit").'),
    t('Vent, til den er færdig (et par minutter). Printeren genstarter og printer en seddel med sine nye adgangskoder.'),
  ];
  const el = h('section', { class: 'view' },
    h('header', { class: 'view-head' }, h('h1', { text: t('Installer firmware') }),
      h('p', { class: 'lede', text: t('Til en ny printer eller én, der ikke starter. Har printeren Wi-Fi, opdaterer den sig selv.') })),
    h('ol', { class: 'steps' }, steps.map((s) => h('li', { text: s }))),
    h('p', { class: 'warning', text: t('Installationen starter printeren forfra: Wi-Fi, logins og adgangskoder slettes, og den skal sættes op igen. Dine værktøjer bliver, medmindre du vælger at slette alt.') }),
    where,
    h('h2', { class: 'section-title', text: t('Finder den ikke kortet?') }),
    h('p', { text: t('Hold BOOT-knappen nede, tryk kort på RESET, og slip BOOT. Prøv så igen. Brug et kabel, der kan overføre data (ikke kun strøm).') }));

  let started = false;
  async function show() {
    if (started) return;
    started = true;
    let manifest = null;
    try {
      const r = await fetch(MANIFEST, { cache: 'no-store' });
      if (r.ok) manifest = await r.json();
    } catch {
      manifest = null;
    }
    if (!manifest?.version) {
      where.replaceChildren(h('p', { class: 'note', text: t('Der er ikke lagt firmware til installation her endnu. Den kommer med næste stabile udgivelse.') }));
      return;
    }
    if (!('serial' in navigator)) {
      where.replaceChildren(h('p', { class: 'note bad', text: t('Denne browser kan ikke tale med USB-enheder. Åbn siden i Chrome eller Edge på en computer.') }));
      return;
    }
    await import('../vendor/esp-web-tools/install-button.js');
    const button = document.createElement('esp-web-install-button');
    button.setAttribute('manifest', MANIFEST);
    button.append(h('button', { slot: 'activate', type: 'button', class: 'print',
      text: t('Installer version {version}', { version: manifest.version }) }));
    button.append(h('p', { slot: 'unsupported', class: 'note bad', text: t('Denne browser kan ikke tale med USB-enheder. Åbn siden i Chrome eller Edge på en computer.') }));
    button.append(h('p', { slot: 'not-allowed', class: 'note bad', text: t('Installation kræver en sikker forbindelse (https).') }));
    where.replaceChildren(button);
  }

  return {
    el,
    title: t('Installer firmware'),
    shown() { show(); },
    update() {},
  };
}
