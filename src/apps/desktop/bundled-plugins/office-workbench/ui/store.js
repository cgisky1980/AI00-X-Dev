import { render } from './document.js';

export function store(ctx) {
  const call=(cmd,request)=>ctx.invoke(cmd,{request});
  const read=filePath=>call('read_file_content',{filePath});
  const exists=path=>call('check_path_exists',{path});
  const write=(dir,file,content)=>call('write_file_content',{workspacePath:dir,filePath:dir+'/'+file,content});
  const move=(oldPath,newPath)=>call('rename_file',{oldPath,newPath});
  const remove=path=>call('delete_file',{path});
  const copy=(sourcePath,destinationPath)=>call('export_local_file_to_path',{sourcePath,destinationPath});
  const filename=d=>d.title.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/,'').replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?=\.|$)/i,'_$1').slice(0,100)+'.'+d.format;
  async function save(dir,doc,base,editedBytes) {
    const key='.ai00-workbench.json',meta=dir+'/'+key;
    return navigator.locks.request('office:'+doc.id,async()=>{
      const prev=await exists(meta)?JSON.parse(await read(meta)):null;
      if((prev?.revision??0)!==base)throw Error('文档版本已变化，请重新打开并合并修改。');
      const next={...doc,revision:base+1};
      const bytes=editedBytes ?? await render(doc.format,doc.model);
      const tmp=(await window.__TAURI__.path.appCacheDir())+'/office-'+crypto.randomUUID();
      const staged=dir+'/.office-output.tmp';
      try {
        await window.__TAURI__.fs.writeFile(tmp,bytes);
        await copy(tmp,staged);
        await write(dir,key+'.tmp',JSON.stringify(next));
        await move(staged,dir+'/'+filename(next));
        await move(meta+'.tmp',meta);
        if(prev?.revision&&filename(prev)!==filename(next)&&await exists(dir+'/'+filename(prev)))await remove(dir+'/'+filename(prev));
      } finally {
        await window.__TAURI__.fs.remove(tmp).catch(()=>{});
      }
      return next.revision;
    });
  }
  return {save,filename,read,write,copy,exists,remove};
}
