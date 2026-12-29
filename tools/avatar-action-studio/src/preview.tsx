import { OutfitPicker } from '../../../packages/aa-avatar-editor/src/Outfits';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AnimatedBase } from '../../../packages/aa-avatar-editor/src/AnimatedBase';
import { BaseAvatar, type BaseDirection } from '../../../packages/aa-avatar-editor/src/BaseAvatar';
import { Eye } from '../../../packages/aa-avatar-editor/src/Eye';
import { palette, sleeves } from '../../../packages/aa-avatar-editor/src/wardrobe';
import { motions, type Motion } from '../../../packages/aa-avatar-editor/src/motion';
import { baseLookDefault, type Dyes } from '../../../packages/aa-avatar-editor/src/wardrobe';
import { portraitOptions, portraitLabels, neutral, type Portrait } from '../../../packages/aa-avatar-editor/src/portrait';
import '../../../packages/design-system/css/tokens.css';
import '../../../packages/design-system/css/skins.css';
import '../../../packages/design-system/css/motion.css';
import './preview.css';
import { HairPicker } from '../../../packages/aa-avatar-editor/src/HairPicker';
import { hairStyle, hairStyles } from '../../../packages/aa-avatar-editor/src/hair';

const initial = {
  ...baseLookDefault, portrait: neutral, hair: true, top: true, skirt: true,
  dyes: { ...baseLookDefault.dyes, hair: '#ffffff' },
};
const views = { F: '正面', L: '朝左', B: '背面', R: '朝右' };
const channels = { skin: '肤色', eyes: '瞳色', hair: '头发', top: '上衣', skirt: '下装' };
const parts = { hair: '短发', top: '上装', skirt: '下装' };
const keys = <T extends object>(obj: T) => Object.keys(obj) as (keyof T & string)[];

function Preview() {
  const [look, set] = useState(initial);
  const [direction, turn] = useState<BaseDirection>('F');
  const [action, play] = useState<Motion>('idle');
  const [take, replay] = useState(0);
  const [tab, select] = useState('装扮');
  function start(id: Motion) {
    if (id === 'wave') turn('F');
    play(id);
    replay(take + 1);
  }
  function dye(key: keyof Dyes, color: string) {
    set({ ...look, dyes: { ...look.dyes, [key]: color } });
  }
  function change(key: keyof Portrait, value: number) {
    set({ ...look, portrait: { ...look.portrait, [key]: value } });
  }
  return <main>
    <header><div><small>Ai00-X　 /　 AVATAR 2.0</small><h1>角色试衣间</h1></div>
      <button onClick={() => { set(initial); turn('F'); start('idle'); }}>恢复初始形象</button></header>
    <article>
      <section>
        <div className="stage">
          <AnimatedBase key={take} direction={direction} look={look} action={action}/>
          <span aria-live="polite">{views[direction]}　/　{motions[action].name}</span>
        </div>
        <div className="views">{keys(views).map(id =>
          <button key={id} aria-pressed={direction === id} onClick={() => {
            turn(id);
            if (id !== 'F' && action === 'wave') start('idle');
          }}><BaseAvatar direction={id} look={look}/>{views[id]}</button>)}</div>
      </section>
      <aside>
        <h2>动作</h2>
        <div className="choices">{keys(motions).map(id =>
          <button key={id} aria-pressed={action === id} onClick={() => start(id)}>{motions[id].name}</button>)}</div>
        <p>挥手会转到正面。再次点击动作可重播。</p>
        <nav>{['装扮','发型','五官','眼睛细节'].map(name => <button key={name} aria-pressed={tab === name} onClick={() => select(name)}>{name}</button>)}</nav>
        {tab === '发型' ? <>
          <h2>发型 · {hairStyles.length} 款</h2>
          <HairPicker look={look} direction={direction} onChange={next => set({...look, hair: next.hair, hairId: next.hairId})}/>
          <label>发色<input type="color" value={look.dyes.hair} onChange={event => dye('hair', event.target.value)}/></label>
        </> :
        <>
        {tab === '装扮' ? <>
          <OutfitPicker look={look} onChange={next => set({...look,...next})}/>
          <div className="choices">{keys(sleeves).map(sleeve => <button key={sleeve} aria-pressed={look.top && (look.sleeve ?? 'none') === sleeve} onClick={() => set({...look, top: true, sleeve})}>{sleeves[sleeve]}</button>)}</div>
          <div className="choices">{keys(parts).map(id =>
            <button key={id} aria-pressed={look[id]} onClick={() => set({ ...look, [id]: !look[id] })}>{id === 'hair' ? hairStyle(look.hairId).name : parts[id]}</button>)}</div>
          <h2>染色</h2>
          <div className="choices">{keys(channels).map(id => <label key={id}>
            <input type="color" value={look.dyes[id]} onChange={event => dye(id, event.target.value)}/>{channels[id]}
          </label>)}</div>
        </> : (tab === '五官' ? ['eyes','face','brows','smile'] as const : ['pupil','lashes','glint'] as const).map(key => <div key={key}>
          <h2>{portraitLabels[key]}</h2>
          <div className={key === 'eyes' || tab === '眼睛细节' ? 'eyes' : 'choices'}>
          {portraitOptions[key].map(([name], index) =>
            <button key={name} aria-pressed={look.portrait[key] === index} onClick={() => { turn('F'); change(key, index); }}>
              {(key === 'eyes' || tab === '眼睛细节') && <svg viewBox="-58 -31 116 62" aria-hidden="true">
                <rect x="-58" y="-31" width="116" height="62" rx="10" fill={look.dyes.skin}/>
                {[-1,1].map(sign => <g key={sign} transform={`translate(${sign * 25} 0) scale(${-sign} 1)`}>
                  <Eye index={key === 'eyes' ? index : look.portrait.eyes} detail={{...look.portrait, [key]: index}} colors={palette(look.dyes)}/>
                </g>)}
              </svg>}
              {name}</button>)}
        </div></div>)}
        </>}
      </aside>
    </article>
    <p>本地预览　·　调整仅在当前页面生效，不会修改账号头像。</p>
  </main>;
}

createRoot(document.getElementById('root')!).render(<Preview/>);
