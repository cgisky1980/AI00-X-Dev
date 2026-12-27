import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { validate } from '../../tools/publisher/versions.mjs';

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tags = execFileSync('git',['tag','--list'],{encoding:'utf8'}).trim().split('\n');
  validate(process.argv[2],JSON.parse(readFileSync('package.json')).version,tags);
}
