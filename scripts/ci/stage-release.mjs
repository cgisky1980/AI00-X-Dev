import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

const tag = process.argv[2];
const beta = /^v\d+\.\d+\.\d+-beta\.\d+$/.test(tag);
assert(beta || /^v\d+\.\d+\.\d+$/.test(tag));
const windowsOnly = process.env.BETA_WINDOWS_ONLY === 'true';
assert(!windowsOnly || beta);
const channel = beta ? 'beta' : 'stable';
const dir = 'release-assets';
const json = file => JSON.parse(readFileSync(file));
const save = (name,data) => writeFileSync(join(dir,name),JSON.stringify(data,null,2));
const platforms = {
  'windows-x64':'windows-x86_64', 'linux-x64':'linux-x86_64',
  'linux-arm64':'linux-arm64', 'macos-x64':'darwin-x86_64', 'macos-arm64':'darwin-arm64',
};

if (process.argv[3] === '--verify') {
  const {assets,draft} = json('uploaded.json');
  assert.equal(draft,true);
  assert.equal(assets.length,readdirSync(dir).length);
  for (const file of readdirSync(dir)) {
    const asset = assets.find(a=>a.name===file);
    assert.equal(asset?.state,'uploaded',file);
    assert.equal(asset.size,statSync(join(dir,file)).size,file);
    assert.equal(asset.digest,'sha256:'+await digest(join(dir,file)),file);
  }
} else {
  mkdirSync(dir);
  const models = json('local-models-manifest.json');
  save('local-models-manifest.json',models.map(model=>({...model,channel})));
  if (beta) {
    const catalog = json('beta-models-manifest.json');
    assert.equal(catalog.channel,channel);
    save('models-manifest.json', catalog);
  }
  const put = (path,name) => {
    assert.equal(basename(name),name);
    assert(!/[\s\\]/.test(name));
    copyFileSync(path,join(dir,name),1);
  };
  for (const [matrix,platform] of Object.entries(platforms)) {
    if (windowsOnly && matrix !== 'windows-x64') continue;
    const prefix = 'artifacts/ai00-x-'+tag+'-'+matrix;
    const files = new Map();
    for (const type of ['resources','bundle']) {
      const root = prefix+'-'+type;
      for (const rel of readdirSync(root,{recursive:true})) {
        const path = join(root,rel);
        if (!statSync(path).isFile()) continue;
        const name = basename(rel);
        if (files.has(name) && /\.(sig|json|zip|exe|msi|AppImage|tar\.gz|dmg|deb|rpm)$/i.test(name)) {
          assert.equal(await digest(path),await digest(files.get(name)), 'Conflicting asset: '+name);
        }
        files.set(name,path);
      }
    }
    const resource = json(files.get('resources-manifest-'+platform+'.json'));
    for (const key of ['main','office','underlay','cua-driver','dsh-plugins']) assert(resource.resources[key],key);
    for (const [key,entry] of Object.entries(resource.resources)) {
      if (['main','office','underlay','sounds','dsh-plugins'].includes(key)) {
        assert.equal(entry.version,tag.slice(1),matrix+' '+key+' version mismatch');
        assert.equal(entry.file,key+'.zip');
      }
      if (key==='cua-driver') assert.equal(entry.file,'cua-driver-'+platform+'.zip');
      assert(entry.size>0,entry.file);
      const path = files.get(entry.file);
      assert.equal(await digest(path),entry.sha256,entry.file);
      assert.equal(statSync(path).size,entry.size);
      if (['main','office','underlay','sounds'].includes(key)) {
        // The loader uses main.zip and underlay.zip by name on every OS.
        if (matrix==='windows-x64') put(path,entry.file);
        else {
          const shared = json(join(dir,'resources-manifest-windows-x86_64.json')).resources[key];
          assert(shared && shared.version===entry.version && shared.kind===entry.kind);
          Object.assign(entry,shared);
          if (!shared.magnet) delete entry.magnet;
        }
      } else {
        if (key==='dsh-plugins') entry.file='dsh-plugins-'+platform+'.zip';
        put(path,entry.file);
        delete entry.magnet;
      }
    }
    const runtime = platform.replace('darwin','macos').replace('arm64','aarch64');
    resource.targetFile='resources-manifest-'+runtime+'.json';
    resource.hostVersion=tag.slice(1);
    resource.channel=channel;
    save(resource.targetFile,resource);
    if (process.argv[3] === '--unsigned') {
      const installer = {windows:/\.(exe|msi)$/i,linux:/\.(AppImage|deb|rpm)$/i,macos:/\.dmg$/i}[matrix.split('-')[0]];
      assert([...files].some(([name,path])=>installer.test(name) && statSync(path).size>0),matrix);
      continue;
    }
    const latest = json(files.get('latest-'+platform+'.json'));
    assert.equal(latest.version,tag.slice(1));
    latest.channel=channel;
    const update = latest.platforms[platform];
    const asset = decodeURIComponent(new URL(update.url).pathname.split('/').pop());
    const repo = beta ? 'cgisky1980/AI00-X-Dev' : 'cgisky1980/AI00-X';
    assert.equal(update.url,`https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(asset)}`);
    assert(update.signature && update.signature===readFileSync(files.get(asset+'.sig'),'utf8').trim());
    // macOS updater archives can have identical names on Intel and Apple Silicon.
    const name = matrix+'-'+asset.replace(/[^A-Za-z0-9._-]/g,'-');
    assert(statSync(files.get(asset)).size>0,asset);
    put(files.get(asset),name);
    put(files.get(asset+'.sig'),name+'.sig');
    update.url=update.url.slice(0,update.url.lastIndexOf('/')+1)+name;
    const target=platform.replace('arm64','aarch64');
    latest.platforms={[target]:update};
    save('latest-'+target+'.json',latest);
    for (const [file,path] of files) {
      if (/\.(dmg|deb|rpm)$/i.test(file)) put(path,matrix+'-'+file.replace(/[^A-Za-z0-9._-]/g,'-'));
    }
  }
}
