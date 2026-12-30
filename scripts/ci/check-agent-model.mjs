import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const models = JSON.parse(readFileSync('local-models-manifest.json', 'utf8'));
const layouts = {
  'deskforge-4b-q4': [
    'DeskForge-Qwen3.5-4B-Q4_K_M.gguf',
    'mmproj-DeskForge-Qwen3.5-4B-F16.gguf',
    'system_prompt.txt',
    'chat_template.jinja',
  ],
  'spark-x26-4b-q8': ['Spark-X2.6-4B-Q8_0.gguf'],
  'spark-x26-17b-q5': ['Spark-X2.6-1.7B-Q5_K_M.gguf'],
  'rwkv7-g1n-3b-q4': ['rwkv7-g1n-2.9b-Q4_K_M.gguf'],
  'rwkv7-g1n-7b-q4': ['rwkv7-g1n-7.2b-Q4_K_M.gguf'],
  'rwkv7-g1n-13b-q4': ['rwkv7-g1n-13.3b-Q4_K_M.gguf'],
  'qwen4-35b-a3b-q4': ['Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf', 'Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf'],
};
assert.deepEqual(models.map(model => model.id), Object.keys(layouts));
for (const model of models) {
  assert.equal(model.backend, 'gguf');
  assert.ok(Number.isSafeInteger(model.version) && model.version > 0);
  assert.deepEqual(model.files.map(file => file.name), layouts[model.id]);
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
}
