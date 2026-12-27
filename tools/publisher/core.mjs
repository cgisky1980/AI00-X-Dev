import { createHash, sign, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';

export const components = [
  ['main', '工作台', 1, 'build:web', 'build:main-zip'],
  ['underlay', '桌宠界面', 1, 'build:underlay', 'build:underlay-zip'],
  ['loader', '启动器', 3, 'build:loader', 'build:loader-zip'],
  ['desktop', '桌面宿主', 3, 'desktop:build:nsis'],
  ['cua-driver', 'CUA 驱动', 2],
  ['dsh-plugins', 'Agent 插件', 2],
  ['sounds', '音效资源', 0],
];

export function owner(path) {
  if (path.startsWith('src/apps/desktop/sounds/')) return 'sounds';
  if (/^src\/web-ui\/|^packages\/vditor\//.test(path)) return 'main';
  if (path.startsWith('src/underlay-ui/')) return 'underlay';
  if (path.startsWith('src/loader-ui/')) return 'loader';
  if (path.startsWith('packages/aa-avatar-')) return 'avatar';
  if (/^packages\/(shared|design-system)\//.test(path)) return 'shared';
  if (path === 'cua-driver.lock.json') return 'cua-driver';
  if (/^(dsh-plugins|packages\/cua-driver-proxy)\//.test(path)) return 'dsh-plugins';
  if (/^src\/(crates|apps)\/|^Cargo\.(toml|lock)$/.test(path)) return 'desktop';
  return 'project';
}

export function changes(raw, untracked = '') {
  const parts = raw.split('\0');
  const files = [];
  for (let i=0; parts[i];) {
    const status = parts[i++][0];
    const from = parts[i++];
    const path = status === 'R' ? parts[i++] : from;
    files.push({status, path, from:from===path ? undefined : from, owner:owner(path)});
  }
  for (const path of untracked.split('\0').filter(Boolean))
    files.push({status:'?',path,owner:owner(path)});
  return files;
}

export function category(subject) {
  const type = subject.split(/[(!:]/,1)[0];
  return ({feat:'新增',fix:'修复',perf:'性能',refactor:'重构',docs:'文档',test:'测试'})[type] || '其他';
}

export async function digest(file) {
  const hash = createHash('sha256');
  for await (const data of createReadStream(file)) hash.update(data);
  return hash.digest('hex');
}

export function policy({channel, rollout}) {
  if (!['stable', 'preview', 'nightly'].includes(channel) ||
      !Number.isInteger(rollout) || rollout < 0 || rollout > 100) throw Error('发布策略无效');
  return {channel, rollout, paused: rollout === 0};
}

export function signed(payload, privateKey, publicKey) {
  if (privateKey.asymmetricKeyType !== 'ed25519') throw Error('需要 Ed25519 密钥');
  const bytes = Buffer.from(JSON.stringify(payload));
  const signature = sign(null, bytes, privateKey);
  if (!verify(null, bytes, publicKey, signature)) throw Error('签名与指定公钥不匹配');
  return {payload: bytes.toString('base64'), signature: signature.toString('base64')};
}
