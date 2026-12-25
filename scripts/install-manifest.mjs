// Writes the install button's manifest for a firmware version to stdout.
// Used by .github/workflows/pages.yml: node scripts/install-manifest.mjs v0.11.0
import { installManifest } from '../js/install.js';

const version = process.argv[2];
if (!/^v\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('usage: node scripts/install-manifest.mjs vX.Y.Z');
  process.exit(1);
}
process.stdout.write(`${JSON.stringify(installManifest(version), null, 2)}\n`);
