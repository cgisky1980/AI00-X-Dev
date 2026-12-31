import { Container, Sprite, Texture } from 'pixi.js';
import { drawLook, motions, type BaseLook, type Motion } from 'aa-avatar-editor/svg';
import type { Direction } from 'aa-avatar-runtime';
import { UNDERLAY_AVATAR_HEIGHT, type AvatarRenderTarget } from './InstalledAvatarView';

const clips: Record<string, Motion> = {
  Idle:'idle', Walk:'walk', Run:'run', Jump:'jump', Wave:'wave', Cheer:'cheer',
  Bow:'bow', Present:'present', SitIdle:'sit', SitMoveInACW:'sit', SitMoveOutACW:'sit',
};

// Reuse rasterized poses per character. The world ticker owns frame advancement.
export class SvgAvatarView implements AvatarRenderTarget {
  readonly view = new Container();
  readonly availableActions = Object.keys(clips);
  readonly height = UNDERLAY_AVATAR_HEIGHT;
  private sprite = new Sprite();
  private cache = new Map<string, Texture>();
  private action = 'Idle';
  private elapsed = 0;
  private readonly soles: (number | null)[] = [null, null];
  groundedShoes() { return this.soles; }
  private speed = 1;
  private pending = false;
  private disposed = false;
  private loop = true;
  private version = 0;
  constructor(private look:BaseLook, private direction:Direction, private onError = console.error) {
    this.sprite.anchor.set(.5, 394/420);
    this.view.addChild(this.sprite);
  }
  setDirection(value:Direction) {
    if (value !== this.direction) { this.direction=value; this.version++; }
  }
  async setAction(action:string, loop=true) {
    if(!Object.hasOwn(clips,action)) throw new Error('Unknown SVG avatar motion');
    this.action=action;
    this.elapsed=0;
    this.loop=loop;
    this.version++;
    await this.paint();
  }
  setPlaybackSpeed(speed:number) { this.speed=speed; }
  alignPose(x:number,y:number) { this.view.position.set(x,y); }
  update(deltaMS:number) {
    this.elapsed+=deltaMS*this.speed;
    if(!this.pending && !this.disposed) void this.paint().catch(this.onError);
  }
  async paint() {
    const action=clips[this.action];
    const {ms,loop}=motions[action];
    let t=loop && this.loop ? this.elapsed%ms : Math.min(ms,this.elapsed);
    if(this.action==='SitIdle') t=ms;
    if(this.action==='SitMoveOutACW') t=ms-t;
    const time=t===ms ? ms : Math.floor(t/50)*50;
    const key=[this.direction,action,time].join('/');
    let texture=this.cache.get(key);
    if(!texture) {
      if(this.pending || this.disposed) return;
      this.pending=true;
      const version=this.version;
      try {
        const canvas=await drawLook(this.look,210,this.direction,action,time);
        if(this.disposed || version!==this.version)return;
        texture=Texture.from(canvas,true);
        this.cache.set(key,texture);
      } finally { this.pending=false; }
    }
    this.sprite.texture=texture;
    this.sprite.scale.set(this.height/166);
    // Use the displayed frame (including asynchronous rasterization), not wall time.
    const phase = time / ms * 2 * Math.PI;
    const stride = action === 'walk' ? 1 : action === 'run' ? 1.5 : 0;
    const side = this.direction === 'L' || this.direction === 'R';
    for (let i = 0; i < 2; i++) {
      const sign = i ? 1 : -1;
      const step = sign * Math.sin(phase) * stride / 1.5;
      const ankle = side ? -step * (action === 'run' ? 34 : 39) : sign * 29;
      this.soles[i] = action === 'jump' || action === 'sit' || sign * Math.cos(phase) * stride > .12
        ? null : ankle * (this.direction === 'R' ? -1 : 1) * this.sprite.scale.x / 2;
    }
    if(this.cache.size>96) {
      const first=this.cache.keys().next().value!;
      this.cache.get(first)?.destroy(true);
      this.cache.delete(first);
    }
  }
  destroy() {
    this.disposed=true;
    this.view.destroy({children:true});
    for(const texture of this.cache.values()) texture.destroy(true);
    this.cache.clear();
  }
}
