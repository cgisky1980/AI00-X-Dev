import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const source = JSON.parse(readFileSync('package.json')).version;
assert(/^\d+\.\d+\.\d+$/.test(source));

const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim();
assert.equal(git('rev-parse','--is-shallow-repository'),'false','Beta numbering requires full history');
// Stable publication tags the accepted source commit without moving develop.
const versions = [source, ...git('tag','--merged','HEAD','--list','v*').split('\n')
  .filter(tag => /^v\d+\.\d+\.\d+$/.test(tag)).map(tag => tag.slice(1))];
const [major, minor, patch] = versions.map(v => v.split('.').map(Number))
  .sort((a,b) => b[0]-a[0] || b[1]-a[1] || b[2]-a[2])[0];
const n = Number(git('rev-list','--first-parent','--count','HEAD'));
assert(Number.isSafeInteger(n) && n > 0 && patch < 65535);
console.log(`${major}.${minor}.${patch+1}-beta.${n}`);
