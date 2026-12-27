import spawn from 'cross-spawn';
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync, copyFileSync, readdirSync, unlinkSync } from 'node:fs';
import { createPrivateKey, createPublicKey, randomUUID, verify } from 'node:crypto';
import { join } from 'node:path';
import { category, changes, components, digest, policy, signed } from './core.mjs';
import { validate } from './versions.mjs';

const base = 'tools/publisher/dist-data';
const repo = 'cgisky1980/AI00-X';
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const save = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2));
function exec(bin, ...args) {
  const out = spawn.sync(bin,args,{encoding:'utf8', windowsHide:true, maxBuffer:32*1024*1024,
    timeout:bin === 'gh' ? 600000 : 3600000, stdio:['ignore','pipe','pipe']});
  if (out.error) throw out.error;
  if (out.status !== 0) throw Error((out.stderr || out.stdout || bin+' 执行失败').slice(-1600));
  return out.stdout.trimEnd();
}
const git = (...args) => exec('git', ...args);
const gh = (...args) => exec('gh', 'release', ...args, '--repo', repo);
const head = () => git('rev-parse', 'HEAD');
const workflow = 'desktop-package.yml';
function dispatch({mode,version,sha}) {
  if (!['build','draft','publish'].includes(mode)) throw Error('请选择构建方式');
  const remote = exec('gh','api','repos/'+repo+'/commits/master','--jq','.sha');
  if (sha!==head() || sha!==remote || git('branch','--show-current')!=='master')
    throw Error('当前提交与 GitHub master 不一致，请同步后刷新');
  const inputs = ['-f','mode='+mode,'-f','expected_sha='+sha];
  if (mode!=='build') {
    const tags = exec('gh','api','--paginate','repos/'+repo+'/tags','--jq','.[].name').split('\n');
    validate(version, JSON.parse(git('show','HEAD:package.json')).version, tags);
    const drafts = JSON.parse(gh('list','--limit','100','--json','tagName'));
    if (drafts.some(r=>r.tagName==='v'+version)) throw Error('该版本已存在，请检查草稿');
    inputs.push('-f','version='+version);
  }
  exec('gh','workflow','run',workflow,'--repo',repo,'--ref','master',...inputs);
  return '已提交 GitHub Actions，刷新任务列表查看进度。';
}
const dirty = () => git('status', '--porcelain', '-z', '--untracked-files=all').split('\0').filter(Boolean);
function scan(requested) {
  const commit = head();
  const tags = git('tag','--merged',commit,'--sort=-version:refname').split('\n')
    .filter(tag => /^v\d+\.\d+\.\d+$/.test(tag) || tag === 'nightly');
  const tag = requested ?? tags.find(t=>t!=='nightly') ?? 'HEAD';
  if (tag !== 'HEAD' && !tags.includes(tag)) throw Error('比较标签不存在或未合入');
  const baseCommit = tag === 'HEAD' ? commit : git('rev-parse','refs/tags/'+tag+'^{commit}');
  const diff = (...args) => git('diff','--name-status','-z','-M100%',...args,'--');
  const released = changes(diff(baseCommit,commit));
  const local = changes(diff(commit),git('ls-files','-o','--exclude-standard','-z'));
  const log = git('log','--format=%h%x09%cs%x09%s',baseCommit+'..'+commit);
  const commits = log.split('\n').filter(Boolean).map(line=>{
    const [hash,date,...parts] = line.split('\t');
    const subject = parts.join(' ');
    return {hash,date,subject,kind:category(subject)};
  });
  const rows = [...components,['avatar','头像资源与运行库'],['shared','设计系统与共享库'],['project','工具、配置及其他']].map(([id,name,level,script]) => {
    const file = 'dist/'+id+'.zip';
    return {id,name,level,build:!!script,count:released.filter(f=>f.owner===id).length,local:local.filter(f=>f.owner===id).length,
      size:existsSync(file) ? statSync(file).size : null};
  });
  return {rows, tag, tags, baseCommit, released, local, commits, branch:git('branch','--show-current'), head:commit, version:read('package.json').version,
    dirty:dirty().length, history:readdirSync(base).filter(id => /^pub-/.test(id) && existsSync(join(base,id,'manifest.json')))
      .sort().reverse().map(id=>read(join(base,id,'manifest.json')))};
}

async function run(req) {
  const {action, id} = req;
  mkdirSync(base,{recursive:true});
  if (action === 'scan') return scan(req.tag);
  if (action === 'runs') return JSON.parse(exec('gh','run','list','--repo',repo,'--workflow',workflow,
    '--limit','8','--json','databaseId,status,conclusion,displayTitle,headSha,createdAt,url'));
  if (action === 'remote') return JSON.parse(gh('list','--limit','12','--json','tagName,isDraft,isPrerelease,publishedAt'));
  const lock = join(base,'busy');
  writeFileSync(lock, String(process.pid), {flag:'wx'});
  try {
    if (action === 'dispatch') return dispatch(req);
    if (action === 'upload') {
      if (!/^pub-\d{13}-[0-9a-f-]{36}$/.test(id)) throw Error('发布编号无效');
      const dir = join(base,id);
      const manifest = read(join(dir,'manifest.json'));
      const file = join(dir,'index.signed.json');
      const key = createPublicKey(readFileSync(process.env.PUBLISHER_PUBLIC_KEY));
      const envelope = read(file);
      const bytes = Buffer.from(envelope.payload,'base64');
      if (manifest.id !== id || !['main','underlay'].includes(manifest.component) ||
          bytes.toString() !== JSON.stringify(manifest) ||
          !verify(null, bytes, key, Buffer.from(envelope.signature,'base64'))) throw Error('签名校验失败');
      const zip = join(dir,manifest.component+'.zip');
      if (await digest(zip) !== manifest.sha256) throw Error('构件已变更');
      gh('create',id,'--draft','--target',manifest.commit,'--title',id,'--notes',manifest.component+' / '+manifest.channel,zip,file);
      const check = join(dir,'verify');
      gh('download',id,'--dir',check);
      for (const asset of [manifest.component+'.zip','index.signed.json']) {
        if (await digest(join(check,asset)) !== await digest(join(dir,asset))) throw Error('远程回读不一致，请检查草稿');
      }
      return 'GitHub 草稿已回读验证，未公开';
    }
    const row = components.find(([key])=>key===id);
    if (!row?.[3]) throw Error('暂不支持独立构建');
    const commit = head();
    const clean = () => !dirty().length && head() === commit;
    const zip = 'dist/'+id+'.zip';
    const receipt = join(base,id+'.json');
    if (action === 'build') {
      const before = clean();
      for (const script of row.slice(3)) {
        exec('pnpm','run',script);
      }
      if (row[2] === 1 && before && clean()) {
        save(receipt,{commit,sha256:await digest(zip)});
        return '构建完成，可签名';
      }
      return '构建完成，仅供本地验证';
    }
    if (action !== 'stage' || row[2] !== 1 || !clean() || !existsSync(receipt))
      throw Error('请先在干净的工作区构建 L1 组件');
    const opts = policy(req);
    const proof = read(receipt);
    if (proof.commit !== commit || proof.sha256 !== await digest(zip)) throw Error('构建记录已失效，请重新构建');
    if (!process.env.PUBLISHER_PRIVATE_KEY || !process.env.PUBLISHER_PUBLIC_KEY)
      throw Error('请按 README 配置本地签名密钥路径');
    const priv = createPrivateKey(readFileSync(process.env.PUBLISHER_PRIVATE_KEY));
    const pub = createPublicKey(readFileSync(process.env.PUBLISHER_PUBLIC_KEY));
    const release = 'pub-'+Date.now()+'-'+randomUUID();
    const dir = join(base,release);
    const manifest = {format:1,id:release,...opts,component:id,level:1,host:read('package.json').version,
      commit,sha256:proof.sha256,size:statSync(zip).size,asset:id+'.zip'};
    const envelope = signed(manifest,priv,pub);
    mkdirSync(dir);
    copyFileSync(zip,join(dir,manifest.asset));
    if (await digest(join(dir,manifest.asset)) !== proof.sha256 || !clean()) throw Error('构建内容发生变化');
    save(join(dir,'index.signed.json'),envelope);
    save(join(dir,'manifest.json'),manifest);
    return '已保存本地签名包，尚未上传';
  } finally { unlinkSync(lock); }
}

try { process.stdout.write(JSON.stringify(await run(JSON.parse(process.argv[2])))); }
catch (error) { console.error(error.message); process.exitCode = 1; }
