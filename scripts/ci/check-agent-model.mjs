import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const models = JSON.parse(readFileSync('local-models-manifest.json', 'utf8'));
assert.equal(models.length, 1);
const [model] = models;
assert.equal(model.id, 'deskforge-4b-q4');
assert.equal(model.backend, 'gguf');
assert.ok(Number.isSafeInteger(model.version) && model.version > 0);
assert.deepEqual(model.files.map(file => file.name), [
  'DeskForge-Qwen3.5-4B-Q4_K_M.gguf',
  'mmproj-DeskForge-Qwen3.5-4B-F16.gguf',
  'system_prompt.txt',
  'chat_template.jinja',
]);
for (const file of model.files) {
  assert.ok(Number.isSafeInteger(file.size) && file.size > 0);
  assert.match(file.sha256, /^[a-f0-9]{64}$/);
  const hosts = file.urls.map(value => {
    const url = new URL(value);
    assert.equal(url.protocol, 'https:');
    return url.hostname;
  });
  assert.ok(new Set(hosts).size >= 2, file.name);
}
