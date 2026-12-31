import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

// The immutable prerelease holds installers. A separate prerelease is the
// discovery endpoint, never Latest. Move manifests only after payloads.
const tag = process.argv[2];
assert.match(tag, /^v\d+\.\d+\.\d+-beta\.\d+$/);
assert.equal(process.env.GITHUB_REF,'refs/heads/develop');
const gh = (...args) => execFileSync('gh',args,{encoding:'utf8'}).trim();
const repo = 'repos/'+process.env.GITHUB_REPOSITORY;
const sha = process.env.GITHUB_SHA;
const alias = 'desktop-beta';
const view = name => JSON.parse(gh('api',repo+'/releases/tags/'+name));
const release = view(tag);
assert(release.prerelease && !release.draft);
assert.equal(gh('api',repo+'/commits/'+tag,'--jq','.sha'),sha);
// 构建期间 develop 可继续推进：只要求构建提交仍在 develop 历史中（拒绝强推丢失/分叉提交）
execFileSync('git', ['fetch', '--no-tags', 'origin', 'develop'], { stdio: 'ignore' });
execFileSync('git', ['merge-base', '--is-ancestor', sha, 'FETCH_HEAD']);
const names = readdirSync('release-assets').filter(n => /\.zip$|\.json(\.sig)?$/.test(n));
const files = names.map(n=>'release-assets/'+n);
const check = assets => {
  for (const name of names) {
    const digest = createHash('sha256').update(readFileSync('release-assets/'+name)).digest('hex');
    assert.equal(assets.find(a=>a.name===name)?.digest,'sha256:'+digest,name);
  }
};
check(release.assets);
const id = gh('api','--paginate',repo+'/releases?per_page=100','--jq','.[]|select(.tag_name=="desktop-beta")|.id');
const current = id ? JSON.parse(gh('api',repo+'/releases/'+id)) : null;
if (!current) {
  gh('release','create',alias,'--prerelease','--latest=false','--target',sha,'--title','Ai00-X Beta updates','--notes',tag,...files);
} else {
  assert(current.prerelease && !current.draft);
  // 版本号必须高于当前通道：防止旧构建后发覆盖更新的 Beta
  const prev = /^v\d+\.\d+\.\d+-beta\.(\d+)$/.exec((current.body || '').trim());
  const next = Number(tag.slice(tag.lastIndexOf('-beta.') + '-beta.'.length));
  if (prev) {
    assert(Number(prev[1]) < next, `beta channel already on ${current.body}; refusing older ${tag}`);
  }
  const order = f => f.endsWith('.zip') ? 0 : f.includes('/latest-') ? 2 : 1;
  for (const phase of [0,1,2]) {
    const batch = files.filter(f=>order(f)===phase);
    assert(batch.length);
    gh('release','upload',alias,'--clobber',...batch);
  }
  gh('release','edit',alias,'--notes',tag,'--prerelease','--latest=false');
}
check(view(alias).assets);
