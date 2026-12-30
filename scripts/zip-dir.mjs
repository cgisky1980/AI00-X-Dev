#!/usr/bin/env node
/**
 * zip-dir.mjs
 *
 * Cross-platform directory → zip archiver.
 *
 * Windows uses PowerShell's Compress-Archive; Linux/macOS use the system `zip`
 * command (present on GitHub-hosted runners and most distros). This replaces
 * the previous PowerShell-only packing that broke on non-Windows runners,
 * which caused `dist/main.zip` / `dist/underlay.zip` to go missing and made
 * tauri-build's `resources` validation fail with "resource path doesn't exist".
 *
 * Usage: node scripts/zip-dir.mjs <srcDir> <destZip>
 */
import { spawnSync } from 'child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { createHash } from 'crypto';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const [src, dest] = process.argv.slice(2);
if (!src || !dest) {
  console.error('usage: node scripts/zip-dir.mjs <srcDir> <destZip>');
  process.exit(1);
}

const absSrc = resolve(src);
const absDest = resolve(dest);

if (!existsSync(absSrc)) {
  console.error(`zip-dir: source dir not found: ${absSrc}`);
  process.exit(0);
}

// Only the desktop split packages share the loader's avatar bootstrap.
// Leave Vite output intact for standalone previews and keep underlay's bench actions.
const shared = ['main', 'underlay'].some(name =>
  absSrc === resolve('dist', name) && absDest === resolve('dist', name + '.zip'));
const stage = shared ? mkdtempSync(join(tmpdir(), 'ai00-split-')) : undefined;
let result;
try {
  if (stage) {
    const excluded = new Set(['avatar-bootstrap.zip', 'avatar-bootstrap-release.json']
      .map(name => join(absSrc, 'avatar', name)));
    cpSync(absSrc, stage, { recursive: true, filter: file => !excluded.has(file) });
    if (absSrc === resolve('dist/main')) splitOffice(stage);
  }
  result = archive(stage ?? absSrc);
} finally {
  if (stage) rmSync(stage, { recursive: true, force: true });
}

function splitOffice(main) {
  const { editorResources: config } = JSON.parse(readFileSync('src/apps/desktop/bundled-plugins/office-workbench/manifest.json'));
  const manifest = JSON.parse(readFileSync(join(main, '.vite/manifest.json')));
  if (!manifest[config.entry]?.isDynamicEntry) throw Error('Missing Office editor entry');
  // Keep chunks reachable from any host entry, including other file previews.
  function reachable(roots, skip) {
    const seen = new Set();
    const files = new Set();
    function visit(id) {
      if (id === skip || seen.has(id)) return;
      seen.add(id);
      const chunk = manifest[id];
      files.add(chunk.file);
      for (const file of chunk.assets ?? []) files.add(file);
      for (const file of chunk.css ?? []) files.add(file);
      for (const child of [...chunk.imports ?? [], ...chunk.dynamicImports ?? []]) visit(child);
    }
    roots.forEach(visit);
    return files;
  }
  const host = reachable(Object.keys(manifest).filter(id => manifest[id].isEntry), config.entry);
  const editor = reachable([config.entry]);
  const plugin = mkdtempSync(join(tmpdir(), 'ai00-office-'));
  try {
    mkdirSync(join(plugin, 'assets'));
    for (const name of readdirSync(join(main, 'assets')).sort()) {
      const file = 'assets/' + name;
      // Worker sub-builds aren't fully listed in Vite's main manifest.
      const worker = config.workerPrefixes.some(prefix => name.startsWith(prefix));
      if (host.has(file) || !(editor.has(file) || worker)) continue;
      const target = join(plugin, file);
      renameSync(join(main, file), target);
      // Avoid forcing a new download solely because the build ran again.
      utimesSync(target, 946684800, 946684800);
    }
    const output = resolve('dist', config.key + '.zip');
    const packed = archive(plugin, output);
    if (packed.status !== 0) throw packed.error ?? Error('Office plugin packaging failed');
    writeFileSync(join(main, 'office.sha256'), createHash('sha256').update(readFileSync(output)).digest('hex'));
    rmSync(join(main, '.vite/manifest.json'));
  } finally {
    rmSync(plugin, { recursive: true, force: true });
  }
}

function archive(directory, destination = absDest) {
  if (process.platform === 'win32') {
    return spawnSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `$ErrorActionPreference='Stop'; Compress-Archive -Path '${directory.replace(/'/g, "''")}/*' -DestinationPath '${destination.replace(/'/g, "''")}' -Force`,
      ],
      { stdio: 'inherit' }
    );
  }
  // zip updates an existing archive in place, which would retain obsolete entries.
  const output = destination + '.new.zip';
  rmSync(output, { force: true });
  const packed = spawnSync('zip', ['-r', '-q', '-X', '-D', output, '.'], { cwd: directory, stdio: 'inherit' });
  if (packed.status === 0) renameSync(output, destination);
  return packed;
}

if (result.error) {
  console.error(`zip-dir: failed to run archiver: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) {
  console.error(`zip-dir: archiver exited ${result.status}`);
  process.exit(result.status ?? 1);
}
console.log(`zip-dir: packed ${absSrc} -> ${absDest}`);
