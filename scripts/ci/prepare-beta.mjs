import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';

// Only run inside a disposable checkout. Cargo and Tauri both read this config.
assert.equal(process.env.AI00_BETA, '1');
assert.equal(process.env.GITHUB_REF, 'refs/heads/develop');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
const {version} = JSON.parse(readFileSync('package.json'));
assert(/^\d+\.\d+\.\d+-beta\.\d+$/.test(version));
const file = 'src/apps/desktop/tauri.conf.json';
const config = JSON.parse(readFileSync(file));
assert.equal(config.identifier, 'com.ai00-x.desktop');
config.identifier += '.beta';
config.productName = 'Ai00-X Beta';
config.mainBinaryName = 'ai00-x-desktop-beta';
config.version = version;
for (const w of config.app.windows) {
  if (w.label === 'loader') w.title = config.productName;
  w.url = w.url.replace(':2100/', ':2110/');
}
config.plugins.updater.endpoints = config.plugins.updater.endpoints.map(url =>
  url.replace('AI00-X/releases/latest/download/', 'AI00-X-Dev/releases/download/desktop-beta/'));
const deb = config.bundle.linux.deb;
deb.files = Object.fromEntries(Object.entries(deb.files).map(([dest, src]) =>
  [dest.replace('ai00-x-desktop.png', 'ai00-x-desktop-beta.png'), src]));
delete deb.postInstallScript;
writeFileSync(file, JSON.stringify(config, null, 2));
