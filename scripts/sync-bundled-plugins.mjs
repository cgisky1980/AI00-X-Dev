import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = fileURLToPath(new URL('../src/apps/desktop/', import.meta.url))
const source = fileURLToPath(new URL('../../plugins/', import.meta.url))
const code = readFileSync(join(desktop, 'src/api/plugin_api.rs'), 'utf8')
const files = [...code.matchAll(/include_str!\(\s*"\.\.\/\.\.\/bundled-plugins\/([\w./-]+)"\s*\)/g)]
if (!files.length) throw new Error('No bundled plugin assets found')
for (const [, name] of files) {
  if (name.split('/').includes('..')) throw new Error(name)
  const dest = join(desktop, 'bundled-plugins', name)
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(join(source, name), dest)
}
console.log('Synced', files.length, 'bundled plugin assets')
