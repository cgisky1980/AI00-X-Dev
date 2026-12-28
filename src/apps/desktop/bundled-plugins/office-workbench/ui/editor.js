import { column } from './document.js';

export function mountEditor(host, doc, position, changed, selected) {
  const model = doc.model;
  function el(parent, tag, text = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  }
  function action(parent, label, fn) {
    const b = el(parent, 'button', label);
    b.className = 'ds-btn';
    b.onclick = fn;
    return b;
  }
  function field(parent, value, label, update, multiline = false) {
    const input = el(parent, multiline ? 'textarea' : 'input');
    input.value = value;
    input.setAttribute('aria-label', label);
    input.oninput = () => { update(input.value); changed(); };
    return input;
  }
  function draw() {
    host.replaceChildren();
    const tools = el(host,'div');
    tools.className='office-actions';
    if (doc.format === 'docx') {
      const body = field(host,model.text,'正文',v=>model.text=v,true);
      body.className='office-paper';
      for (const [label,mark] of [['正文',''],['标题','# '],['列表','- ']]) {
        action(tools,label,()=>{
          const start=body.value.lastIndexOf('\n',body.selectionStart-1)+1;
          const end=body.value.indexOf('\n',body.selectionEnd);
          const stop=end<0?body.value.length:end;
          body.setRangeText(body.value.slice(start,stop).split('\n').map(l=>mark+l.replace(/^(#{1,3} |[-*] )/,'')).join('\n'),start,stop,'select');
          body.oninput(); body.focus();
        });
      }
      body.focus();
      body.setSelectionRange(position.start??0,position.end??0);
      body.onselect=()=>selected({start:body.selectionStart,end:body.selectionEnd,text:body.value.slice(body.selectionStart,body.selectionEnd)});
      return;
    }
    if (doc.format === 'xlsx') {
      const i=Math.min(position.sheet??0,model.sheets.length-1), sheet=model.sheets[i], rows=sheet.rows;
      const r=Math.min(position.row??0,rows.length-1), c=Math.min(position.col??0,rows[0].length-1);
      function move(next) {Object.assign(position,next);selected(position);draw();}
      for(const [j,s] of model.sheets.entries()) action(tools,s.name,()=>move({sheet:j,row:0,col:0}));
      action(tools,'＋工作表',()=>{
        let n=model.sheets.length+1;
        while(model.sheets.some(s=>s.name==='Sheet'+n))n++;
        model.sheets.push({name:'Sheet'+n,rows:[Array(6).fill('')]});changed();move({sheet:model.sheets.length-1,row:0,col:0});
      });
      const title=el(tools,'input');title.value=sheet.name;title.setAttribute('aria-label','工作表名称');
      title.onchange=()=>{const v=title.value.trim();if(!v||v.length>31||/[\\/:*?\[\]]/.test(v)||model.sheets.some(s=>s!==sheet&&s.name.toLowerCase()===v.toLowerCase())){title.value=sheet.name;return;}sheet.name=v;changed();draw();};
      const ops=el(host,'div');ops.className='office-actions';
      const mutate=fn=>{fn();changed();draw();};
      action(ops,'插入行',()=>mutate(()=>rows.splice((position.row??0)+1,0,Array(rows[0].length).fill(''))));
      action(ops,'删除行',()=>{if(rows.length>1)mutate(()=>rows.splice(position.row??0,1));});
      action(ops,'插入列',()=>mutate(()=>rows.forEach(row=>row.splice((position.col??0)+1,0,''))));
      action(ops,'删除列',()=>{if(rows[0].length>1)mutate(()=>rows.forEach(row=>row.splice(position.col??0,1)));});
      const table=el(host,'table');table.className='office-grid';
      const header=el(table,'tr');el(header,'th');rows[0].forEach((_,j)=>el(header,'th',column(j)));
      rows.forEach((row,y)=>{const tr=el(table,'tr');el(tr,'th',String(y+1));row.forEach((v,x)=>{
        const cell=field(el(tr,'td'),v,column(x)+(y+1),value=>row[x]=value);
        cell.onfocus=()=>{Object.assign(position,{sheet:i,row:y,col:x,range:column(x)+(y+1)});selected(position);};
        cell.onpointerdown=e=>{if(e.shiftKey){e.preventDefault();position.range=column(position.col??0)+((position.row??0)+1)+':'+column(x)+(y+1);selected(position);range.textContent=position.range;}};
        if(y===r&&x===c)queueMicrotask(()=>cell.isConnected&&cell.focus());
      });});
      const range=el(ops,'output',position.range??'A1');table.onfocusin=()=>range.textContent=position.range;
      return;
    }
    const slides=model.slides,i=Math.min(position.slide??0,slides.length-1),slide=slides[i];
    const go=index=>{position.slide=index;selected(position);draw();};
    for(const [label,fn] of [
      ['新增页',()=>{slides.splice(i+1,0,{title:'',body:'',notes:''});return i+1;}],
      ['复制页',()=>{slides.splice(i+1,0,{...slide});return i+1;}],
      ['删除页',()=>{if(slides.length>1)slides.splice(i,1);return Math.min(i,slides.length-1);}],
      ['前移',()=>{if(i===0)return i;slides.splice(i-1,0,slides.splice(i,1)[0]);return i-1;}],
      ['后移',()=>{if(i===slides.length-1)return i;slides.splice(i+1,0,slides.splice(i,1)[0]);return i+1;}],
    ])action(tools,label,()=>{const next=fn();changed();go(next);});
    const layout=el(host,'div');layout.className='office-slides';
    const strip=el(layout,'nav'),page=el(layout,'section');
    const thumbs=slides.map((s,j)=>action(strip,(j+1)+' · '+(s.title||'空白页'),()=>go(j)));
    for(const [key,label] of [['title','标题'],['body','正文'],['notes','演讲备注']]){
      const input=field(page,slide[key],label,v=>{slide[key]=v;if(key==='title')thumbs[i].textContent=(i+1)+' · '+(v||'空白页');},key!=='title');
      input.placeholder=label;input.onfocus=()=>selected({slide:i,field:key});
    }
  }
  draw();
}
