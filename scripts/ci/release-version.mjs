import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

function rank(version) {
  if (!/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.test(version))
    throw Error('Expected a stable version in major.minor.patch format');
  return version.split('.').reduce((value, part) => {
    if (Number(part) > 65535) throw Error('Version component out of range');
    return value * 65536 + Number(part);
  }, 0);
}

const candidate = rank(process.argv[2]);
const source = rank(JSON.parse(readFileSync('package.json')).version);
const tags = execFileSync('git', ['tag', '--list'], {encoding:'utf8'}).trim().split('\n');
if (candidate < source || tags.some(tag => /^v\d+\.\d+\.\d+$/.test(tag) && candidate <= rank(tag.slice(1))))
  throw Error('Release version must exceed existing tags and cannot precede the source version');
