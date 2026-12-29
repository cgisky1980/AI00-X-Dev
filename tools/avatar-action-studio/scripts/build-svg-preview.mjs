import { build } from 'vite';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const result = await build({
  configFile: false,
  root: fileURLToPath(new URL('../', import.meta.url)),
  define: { 'process.env.NODE_ENV': '"production"' },
  esbuild: { jsx: 'automatic' },
  build: {
    write: false,
    lib: { entry: 'src/preview.tsx', formats: ['iife'], name: 'AvatarPreview' },
  },
});
const files = (Array.isArray(result) ? result[0] : result).output;
const css = files.find(file => file.fileName.endsWith('.css')).source;
const js = files.find(file => file.type === 'chunk').code;
const html = `<!doctype html>
<html lang="zh-CN" data-skin="obsidian-atelier" data-theme="dark" data-theme-type="dark">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ai00-X · 角色试衣间</title>
<script>
try {
  const root = document.documentElement;
  const mode = localStorage.getItem('ai00-x:skin-mode') || localStorage.getItem('ai00-x:theme-selection');
  const light = mode === 'light';
  root.dataset.skin = localStorage.getItem('ai00-x:skin') || (light ? 'alabaster-studio' : 'obsidian-atelier');
  root.dataset.theme = root.dataset.themeType = light ? 'light' : 'dark';
} catch {}
</script>
<style>${css}</style><body><div id="root"></div><script>${js.replaceAll('</script', '<\\/script')}</script></body></html>`;
await writeFile(process.argv[2] || 'avatar-preview.html', html);
