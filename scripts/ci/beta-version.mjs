import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const source = JSON.parse(readFileSync('package.json')).version;
assert(/^\d+\.\d+\.\d+$/.test(source));
const [major, minor, patch] = source.split('.').map(Number);
const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim();
assert.equal(git('rev-parse','--is-shallow-repository'),'false','Beta numbering requires full history');
const n = Number(git('rev-list','--first-parent','--count','HEAD'));
assert(Number.isSafeInteger(n) && n > 0 && patch < 65535);
console.log(`${major}.${minor}.${patch+1}-beta.${n}`);
