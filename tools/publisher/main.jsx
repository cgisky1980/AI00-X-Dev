import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { BrandMark, Button } from '@ai00-x/design-system';
import { GitBranch, RefreshCw, Package, History, Github, Hammer, ShieldCheck, GitCompare } from 'lucide-react';
import { Compare } from './Compare';
import { CloudRelease } from './CloudRelease';
import { groups } from './groups.mjs';
import '@ai00-x/design-system/styles.css';
import './style.css';

const tabs = [['更新对比', GitCompare], ['组件构建', Package], ['本地签名包', History], ['GitHub 版本', Github], ['云端构建发布', Github]];
const channels = {stable:'稳定', preview:'预览', nightly:'开发'};
const scan = tag => invoke('publisher', {request:{action:'scan',tag}});

function App() {
  const [data,setData] = useState(null);
  const [tab,setTab] = useState(0);
  const [id,select] = useState('main');
  const [channel,setChannel] = useState('stable');
  const [rollout,setRollout] = useState(10);
  const [busy,setBusy] = useState('');
  const [msg,setMsg] = useState('');
  const [remote,setRemote] = useState([]);
  const [confirm,setConfirm] = useState(null);
  const row = data?.rows.find(r=>r.id===id);

  async function run(action, target=id, tag=data?.tag) {
    setConfirm(null);
    setBusy({scan:'读取仓库',remote:'同步版本列表',build:'构建中，请勿关闭窗口',stage:'正在签名',upload:'上传并回读校验'}[action]);
    setMsg('');
    try {
      if (action !== 'scan') {
        const result = await invoke('publisher',{request:{action,id:target,channel,rollout}});
        if (action === 'remote') setRemote(result);
        else setMsg(result);
      }
      setData(await scan(tag));
    } catch (err) { setMsg(String(err)); }
    finally { setBusy(''); }
  }
  useEffect(()=>{run('scan')},[]);
  return <main>
    <header><BrandMark size={32}/><strong>Ai00-X Publisher</strong>
      <code><GitBranch size={15}/>{data?.branch} · {data?.head.slice(0,8)}</code>
      <Button disabled={!!busy} onClick={()=>run(tab===3?'remote':'scan')}><RefreshCw size={15}/> 刷新</Button>
    </header>
    <div className="heading"><h1>发布控制台</h1>
      {data && tab<2 && <label className="baseline">比较基线　
        <select value={data.tag} disabled={!!busy} onChange={e=>run('scan',id,e.target.value)}>
          {[...data.tags,'HEAD'].map(t=><option key={t}>{t}</option>)}
        </select>　→　<code>HEAD · {data.head.slice(0,8)}</code>
      </label>}
    </div>
    <nav>{tabs.map(([label,Icon],i)=><Button key={label} disabled={!!busy} variant={i===tab?'primary':'ghost'}
      onClick={()=>{setTab(i);setConfirm(null);setMsg('');if(i===3)run('remote')}}><Icon size={16}/>{label}</Button>)}</nav>
    <output aria-live="polite">{busy || msg}</output>
    {tab===4 && data && <CloudRelease key={data.head} data={data}/>}
    {tab===0 && data && <Compare key={data.tag} data={data} openBuild={key=>{select(key);setTab(1)}}/>}
    {tab===1 && row && <div className="layout">
      <section><div className="line"><span>组件</span><span>级别</span><span>涉及文件</span><span>本地 ZIP</span></div>
        {groups.slice(0,3).map(([name,ids])=><div key={name}><h3>{name}</h3>
        {data.rows.filter(r=>ids.includes(r.id)&&r.level!=null).map(r=><button className="line" disabled={!!busy} aria-pressed={r.id===id} key={r.id}
          onClick={()=>{select(r.id);setMsg('')}}><strong>{r.name}</strong><code>L{r.level}</code><code>{r.count}</code>
          <code>{r.size?(r.size/1048576).toFixed(1)+' MB':'—'}</code></button>)}
        </div>)}
        <p>仅计版本直接差异。共享依赖和工作区改动请在更新对比中复核。</p>
      </section>
      <section><h2>{row.name} <code>{row.id}</code></h2>
        <p>{['按需读取','重新加载界面','重启组件','重新启动应用'][row.level]}</p>
        {row.build ? <Button variant="primary" disabled={!!busy} onClick={()=>run('build')}><Hammer size={16}/>构建 {id==='desktop'?'NSIS':'ZIP'}</Button> :
          <p>随桌面宿主一起构建</p>}
        {row.level===1 && <>
          <h3>签名策略</h3>
          <div className="group">{Object.entries(channels).map(([key,label])=><Button key={key} size="sm"
            variant={channel===key?'primary':'default'} disabled={!!busy} onClick={()=>setChannel(key)}>{label}</Button>)}</div>
          <label>灰度比例 <code>{rollout}% {rollout===0?'暂停':''}</code>
            <input type="range" min="0" max="100" value={rollout} disabled={!!busy} onChange={e=>setRollout(Number(e.target.value))}/></label>
          <Button disabled={!!busy||!!data.dirty||!row.size} onClick={()=>run('stage')}><ShieldCheck size={16}/>生成本地签名包</Button>
          <p>{data.dirty?'存在未提交文件，仅可试构建。':'需要当前提交的构建记录和本地密钥。'}</p>
        </>}
        <p>宿主 {data.version} · 版本差异 {row.count} · 本地改动 {row.local}</p>
      </section>
    </div>}
    {tab===2 && <section><h2>本地签名包</h2><p>上传到 cgisky1980/AI00-X 的草稿仅供审核，不会发布为 Latest。</p>
      {!data?.history.length && <p>暂无记录。请在组件构建中为工作台或桌宠界面生成签名包。</p>}
      {data?.history.map(item=><article key={item.id}><code>{item.component} · {item.channel} · {item.rollout}% · {item.commit.slice(0,8)}</code>
        <small>{item.id}</small>
        {confirm===item.id ? <><Button disabled={!!busy} onClick={()=>run('upload',item.id)}>确认上传到 GitHub</Button>
          <Button onClick={()=>setConfirm(null)}>取消</Button></> :
          <Button disabled={!!busy} onClick={()=>setConfirm(item.id)}>上传草稿</Button>}</article>)}</section>}
    {tab===3 && <section><h2>cgisky1980/AI00-X</h2>
      {!remote.length&&!busy&&!msg&&<p>没有可见版本</p>}
      {remote.map(r=><article key={r.tagName}><code>{r.tagName}</code>　{r.isDraft?'草稿':r.isPrerelease?'预发布':'正式版'}　{r.publishedAt}　
        {data?.tags.includes(r.tagName) && <Button disabled={!!busy} size="sm"
          onClick={()=>{setTab(0);run('scan',id,r.tagName)}}>与当前提交比较</Button>}
      </article>)}</section>}
  </main>;
}
createRoot(document.getElementById('root')).render(<App/>);
