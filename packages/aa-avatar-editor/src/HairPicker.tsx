import { useState } from 'react';
import { groups, hairStyle, hairStyles } from './hair';
import { BaseAvatar, type BaseDirection } from './BaseAvatar';
import type { BaseLook } from './wardrobe';
import './hair-picker.css';

export function HairPicker({ look, direction, onChange }: {
  look: BaseLook;
  direction: BaseDirection;
  onChange: (look: BaseLook) => void;
}) {
  const selected = hairStyle(look.hairId);
  const [group, setGroup] = useState(hairStyle(look.hairId).group);
  return <div className="aa-hair">
    <div role="group" aria-label="发型分类">
      {[...groups.slice(8), ...groups.slice(0, 8)].map(name => <button key={name} type="button" aria-pressed={group === name}
        onClick={() => setGroup(name)}>{name}</button>)}
    </div>
    <div role="group" aria-label="发型款式">
      {hairStyles.filter(style => style.group === group).map(style => (
        <button key={style.id} type="button" aria-pressed={look.hair && selected.id === style.id}
          onClick={() => onChange({ ...look, hair: true, hairId: style.id })}>
          <BaseAvatar direction={direction} look={{...look, hair: true, hairId: style.id}} portraitOnly/>
          {style.name}
        </button>
      ))}
    </div>
    <button type="button" aria-pressed={!look.hair} onClick={() => onChange({ ...look, hair: !look.hair })}>
      {look.hair ? '取下' : '戴上'} · {selected.name}
    </button>
  </div>;
}
