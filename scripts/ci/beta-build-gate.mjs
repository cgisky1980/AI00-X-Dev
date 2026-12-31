// 推送门禁：避免每次 push 都打包 Windows Beta。
// 触发条件（满足其一）：
//   1. 显式构建：提交信息含 [beta] 或 [build]
//   2. 批量构建：距 desktop-beta 通道当前版本，develop 第一父链新增 ≥ 10 个提交
// 不满足时输出 build=false，后续打包/发布任务跳过（CI 仍在 ci.yml 照常跑）。
import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const BATCH = 10;

const write = (key, value) => {
  console.log(`${key}=${value}`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  }
};

const message = process.env.COMMIT_MESSAGE ?? '';
const marker = /\[(?:beta|build)\]/i.exec(message);
if (marker) {
  write('build', 'true');
  write('reason', `explicit ${marker[0]}`);
  process.exit(0);
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const head = Number(git('rev-list', '--first-parent', '--count', 'HEAD'));

let last = 0;
let lookupError = '';
try {
  const repo = process.env.GITHUB_REPOSITORY;
  const body = execFileSync(
    'gh',
    ['api', `repos/${repo}/releases/tags/desktop-beta`, '--jq', '.body'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
  const match = /^v\d+\.\d+\.\d+-beta\.(\d+)$/.exec(body);
  if (match) last = Number(match[1]);
  else lookupError = `unexpected beta channel body: ${body.slice(0, 60)}`;
} catch (error) {
  const detail = `${error.stdout ?? ''}${error.stderr ?? ''}`;
  if (!/HTTP 404|Not Found/i.test(detail)) {
    lookupError = `beta channel lookup failed: ${detail.trim().split('\n').pop() ?? ''}`;
  }
}

if (lookupError) {
  // 查询失败时保守跳过批量构建；显式 [beta]/[build] 或手动 dispatch 仍可发布
  write('build', 'false');
  write('reason', lookupError);
  process.exit(0);
}

const since = head - last;
if (since < 0) {
  write('build', 'false');
  write('reason', `head ${head} is behind beta.${last}; skip`);
  process.exit(0);
}
write('build', since >= BATCH ? 'true' : 'false');
write('reason', `${since} first-parent commits since ${last ? `beta.${last}` : 'initial'}`);
