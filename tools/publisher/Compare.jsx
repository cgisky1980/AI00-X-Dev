import React, {useState} from 'react';
import { Button } from '@ai00-x/design-system';
import { ArrowRight, Search } from 'lucide-react';
import { groups } from './groups.mjs';

const statusNames = {A:'新增',M:'修改',D:'删除',R:'移动',T:'类型',U:'冲突','?':'未跟踪'};
const number = n => n.toLocaleString('zh-CN');

export function Compare({data, openBuild}) {
  const [view,setView] = useState('commits');
  const [component,setComponent] = useState('');
  const [filter,setFilter] = useState('');
  const [query,setQuery] = useState('');
  const [limit,setLimit] = useState(20);
  const logs = view === 'commits';
  const local = view === 'local';
  const chosen = data.rows.find(r=>r.id===component);
  const items = data[view].filter(item=>!component || item.owner===component);
  const types = logs ? ['新增','修复','性能','重构','文档','测试','其他'] : Object.keys(statusNames);
  const kind = item => logs ? item.kind : item.status;
  const matches = items.filter(item=>(!filter || filter===kind(item)) &&
    (logs ? item.hash+' '+item.subject : item.path+' '+(item.from||'')).toLowerCase().includes(query.toLowerCase()));
  function show(next,id='') {
    setComponent(id);
    setView(next);
    setFilter('');
    setQuery('');
    setLimit(20);
  }
  return <>
    <div className="metrics">
      {[['commits','更新记录',data.commits.length,'按提交说明分类'],['released','版本文件差异',data.released.length,'仅已提交内容'],['local','工作区差异',data.local.length,'含未跟踪文件']].map(([key,title,count,note])=>
        <button key={key} aria-pressed={view===key} onClick={()=>show(key)}>
          <span>{title}</span><code>{number(count)}</code><small>{note}</small>
        </button>)}
    </div>
    <div className="compare">
      <section className="tree">
        <h2>按组件查文件</h2>
        {groups.map(([name,ids])=><div key={name}>
          <h3>{name}</h3>
          {ids.map(id=>data.rows.find(r=>r.id===id)).map(row=>
            <button key={row.id} aria-pressed={component===row.id}
              onClick={()=>show(local?'local':'released',row.id)}>{row.name}<code>{number(local?row.local:row.count)}</code></button>)}
        </div>)}
      </section>
      <section>
        <div className="heading">
          <h2>{logs?'本次更新':chosen?.name || (local?'工作区文件':'版本文件')}</h2>
          {chosen?.build && <Button size="sm" onClick={()=>openBuild(component)}>前往构建 <ArrowRight size={14}/></Button>}
          {chosen && <Button size="sm" variant="ghost" onClick={()=>show(view)}>全部文件</Button>}
          <label className="search"><Search size={16}/><input type="search" aria-label="搜索差异"
            placeholder={logs?'搜索提交或关键词':'搜索路径'} value={query} onChange={e=>{setQuery(e.target.value);setLimit(20)}}/></label>
        </div>
        <div className="filters">{['',...types].map(type=>{
          const count = type ? items.filter(i=>kind(i)===type).length : items.length;
          return (count || !type) ? <button key={type} aria-pressed={filter===type} onClick={()=>{setFilter(type);setLimit(20)}}>
            {type?(logs?type:statusNames[type]):'全部'} <code>{number(count)}</code></button> : null;
        })}</div>
        {matches.slice(0,limit).map(item=>logs?
          <article className="entry" key={item.hash}><span>{item.kind}</span>
            <div>{item.subject.replace(/^[a-z]+(?:\([^)]+\))?!?:\s*/,'')}
              <small>{item.date}　{item.hash}　{item.subject.match(/^[a-z]+\(([^)]+)\)/)?.[1]}</small></div></article>:
          <article className="entry" key={item.path}><span>{statusNames[item.status]||item.status}</span>
            <code>{item.from && item.from+' → '}{item.path}</code></article>)}
        {!matches.length && <p>{query?'没有匹配项':logs?'没有新增提交':'没有文件差异'}</p>}
        {matches.length>limit && <Button onClick={()=>setLimit(limit+50)}>加载更多 · 剩余 {number(matches.length-limit)}</Button>}
      </section>
    </div>
  </>;
}
