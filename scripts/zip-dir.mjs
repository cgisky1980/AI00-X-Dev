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
import { cpSync, existsSync, mkdtempSync, renameSync, rmSync } from 'fs';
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
  }
  result = archive(stage ?? absSrc);
} finally {
  if (stage) rmSync(stage, { recursive: true, force: true });
}

function archive(directory) {
  if (process.platform === 'win32') {
    return spawnSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `Compress-Archive -Path '${directory.replace(/'/g, "''")}/*' -DestinationPath '${absDest.replace(/'/g, "''")}' -Force`,
      ],
      { stdio: 'inherit' }
    );
  }
  // zip updates an existing archive in place, which would retain obsolete entries.
  const output = absDest + '.new.zip';
  rmSync(output, { force: true });
  const packed = spawnSync('zip', ['-r', '-q', output, '.'], { cwd: directory, stdio: 'inherit' });
  if (packed.status === 0) renameSync(output, absDest);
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
