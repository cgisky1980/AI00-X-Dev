import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Button } from '@ai00-x/design-system';
import { compare, parts } from './versions.mjs';

const modes = {build:'仅构建',draft:'生成草稿',publish:'自动公开发布'};
const labels = {success:'成功',failure:'失败',queued:'排队中',in_progress:'构建中',cancelled:'已取消'};
function nextVersion(data) {
  const last = data.tags.find(t=>t.startsWith('v'))?.slice(1);
  if (!last || compare(data.version,last)>0) return data.version;
  const [major,minor,patch] = parts(last);
  return [major,minor,patch+1].join('.');
}

export function CloudRelease({data}) {
  const [mode,setMode] = useState('draft');
  const [version,setVersion] = useState(()=>nextVersion(data));
  const [runs,setRuns] = useState([]);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const [confirmed,setConfirmed] = useState(false);
  async function submit(action) {
    setBusy(true);
    setConfirmed(false);
    setMessage('');
    try {
      const result = await invoke('publisher',{request:{action,mode,version,sha:data.head}});
      if (action==='runs') setRuns(result);
      else setMessage(result);
    } catch (error) { setMessage(String(error)); }
    finally { setBusy(false); }
  }
  useEffect(()=>{submit('runs')},[]);
  return <div className="layout">
    <section>
      <h2>GitHub Actions · 桌面端</h2>
      <p>构建 GitHub master 已推送的提交 <code>{data.head.slice(0,8)}</code>。不包含本地未提交文件。</p>
      <p>Windows x64 · macOS Intel / Apple Silicon · Linux x64 / ARM64</p>
      <div className="filters">{Object.entries(modes).map(([key,label])=>
        <button key={key} disabled={busy} aria-pressed={mode===key} onClick={()=>{setMode(key);setConfirmed(false);setMessage('')}}>{label}</button>)}</div>
      {mode!=='build' && <label className="search">版本号
        <input value={version} disabled={busy} onChange={e=>{setVersion(e.target.value);setConfirmed(false)}}/>
      </label>}
      <p>{mode==='build'?'只保存 Actions 构件，不创建 Release。':mode==='draft'?
        '校验五个平台产物后创建 GitHub Release 草稿，审核后再公开。':
        '上传校验通过后立即公开为 Latest，现有用户可能收到更新。'}</p>
      {mode==='publish' && <label><input type="checkbox" checked={confirmed} disabled={busy}
        onChange={e=>setConfirmed(e.target.checked)}/> 确认公开发布 v{version}</label>}
      <Button variant="primary" disabled={busy||data.branch!=='master'||(mode==='publish'&&!confirmed)}
        onClick={()=>submit('dispatch')}>{busy?'正在请求 GitHub…':'一键'+modes[mode]}</Button>
      {data.branch!=='master' && <p>仅支持 master 分支。</p>}
      <output aria-live="polite">{message}</output>
    </section>
    <section><div className="heading"><h2>近期任务</h2>
      <Button disabled={busy} size="sm" onClick={()=>submit('runs')}>刷新任务</Button></div>
      {runs.map(run=><article key={run.databaseId}>{run.displayTitle}
        <small>{labels[run.conclusion||run.status]||run.conclusion||run.status} · {run.headSha.slice(0,8)} · {run.createdAt.slice(0,10)}</small>
        <code>{run.url}</code></article>)}
    </section>
  </div>;
}
