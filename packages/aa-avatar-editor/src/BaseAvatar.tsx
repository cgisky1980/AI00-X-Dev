import { Beard } from './Beard';
import { ink } from './wardrobe';
import { expression } from './Interaction';
import { Headwear } from './Accessories';
import { Footwear } from './Footwear';
import { longLeg } from './collection';
import { ProfileBottom, SeatedBack } from './ProfileBottom';
import { Bottom, TopDetail, bottomScale, frontLeg } from './Outfits';
import { ActionArm, armPose, active, ProfileLeg } from './ActionLimbs';
import { Eye } from './Eye';
import { faces, brows, smiles, neutral, type Portrait } from './portrait';
import { Hair } from './HairLayer';
import { hairStyle } from './hair';

import { samplePose, type Pose } from './motion';
export type BaseDirection = 'F' | 'B' | 'L' | 'R';
import { palette, tuckedHem, type BaseLook, type Palette } from './wardrobe';

// Approved B proportions. Keep the origin on the body centerline for wearable layers.
export function BaseAvatar({ direction, look, pose = samplePose('still', 0), portraitOnly = false }: {
  direction: BaseDirection; look: BaseLook; pose?: Pose; portraitOnly?: boolean;
}) {
  const portrait = expression(look.portrait ?? neutral, pose);
  const colors = palette(look.dyes);
  const hair = { colors, hat:look.gear?.hat, style: hairStyle(look.hairId), swing: pose.hairSwing, tailSwing: pose.tailSwing };
  const side = direction === 'L' || direction === 'R';
  const sleeve = look.top ? look.sleeve : undefined;
  // The sole becomes visible only as the toes turn up late in the sit.
  const toeLift = Math.max(0, (pose.sit - .62) / .38);
  // Both profiles face left before mirroring. A negative angle lowers the chin.
  const pitch = side ? -14 * pose.bow - 5 * pose.crouch - 3 * pose.run : 0;
  const hideUpper = direction === 'F' ? Math.min(1,toeLift*2.5) : Math.min(1,pose.sit*1.45);
  const tilt = `translate(${side ? -pose.run * 7 - pose.crouch * 6 : 0} ${pose.rise}) rotate(${pose.nod + pitch} 0 175)`;
  return (
    <svg viewBox={portraitOnly ? '-165 -28 330 330' : '-210 -48 420 420'} width="100%" height="100%" aria-hidden="true"
      strokeLinecap="round" strokeLinejoin="round" fill="#56454a">
      <g transform={`translate(0 ${pose.y + (look.hair && ['ballet','ronin','jade'].includes(hair.style.id) ? 28 * pose.flight : 0)})`}>
      {side ? (
        <g transform={direction === 'R' ? 'scale(-1 1)' : undefined}>
          {look.hair && <g transform={tilt}><Hair {...hair} layer="profileBack"/></g>}
          <Profile direction={direction} pose={pose} colors={colors} look={look} />
          <g transform={tilt}>
          <ProfileFace portrait={portrait} colors={colors} />
          <SideExpression subtle={look.gender === 'male'} blink={pose.blink > 0.5 || pose.bow > .55 || pose.cheer > .68} portrait={portrait} colors={colors} />
          <Beard look={look} side/>
          {look.hair && <Hair {...hair} layer="side" mirrored={direction === 'R'}/>}
          <g data-part="ear">
            <path d="M-9 116C-4 105 12 107 14 119C16 129 10 135 6 139Q0 145 -5 137" fill={colors.skin} stroke={ink} strokeWidth="2.7"/>
            <path d="M-5 122C-2 113 8 114 8 122Q8 128 1 133Q3 126 -4 125Q1 121 4 123Q3 117 -5 122Z" fill="#e99286"/>
          </g>
          <Headwear gear={look.gear} side/>
          </g>
          <ActionArm sleeve={sleeve} pose={pose} colors={colors} side sign={1}/>
        </g>
      ) : (
        <>
          {look.hair && direction === 'F' && <g transform={tilt}><Hair {...hair} layer="behind"/></g>}
          {direction === 'B' ? <Back dressed={look.top} sleeve={sleeve} pose={pose} colors={colors} /> : <Body dressed={look.top} pose={pose} colors={colors} sleeve={sleeve} />}
          {hideUpper < 1 && [-1,1].map(sign=>{
            const {x,foot} = frontLeg(pose,sign);
            return <g key={sign} opacity={1-hideUpper} transform={`translate(${x} ${foot-(direction==='B'?12*pose.sit:0)}) scale(${sign*(1-.45*hideUpper)} ${1-.65*hideUpper})`}>
              <Footwear gear={look.gear} rear={direction==='B'} covered={look.skirt && longLeg(look.bottomId)}/>
            </g>;
          })}
          <Clothing pose={pose} colors={colors} direction={direction} look={look} />
          {direction === 'F' && toeLift > 0 && [-1,1].map(sign => {
            const { x, foot } = frontLeg(pose, sign);
            return <g key={sign} data-part="sole" opacity={Math.min(1, toeLift * 7)} transform={`translate(${x} ${foot}) scale(${sign} ${.18 + .82 * toeLift})`}>
              {look.gear?.shoes !== undefined ? <Footwear gear={look.gear} sole/> : <>
              <path d="M-12 -6Q-15 -14 -16 -28C-17 -41 -6 -44 5 -40Q21 -37 16 -22L12 -7C10 2 -9 3 -12 -6Z" fill={colors.skin} stroke={ink} strokeWidth="2.6"/>
              <path d="M-10 -23Q-1 -32 12 -24Q12 -18 3 -20Q-7 -17 -10 -23M-7 -9Q-1 -15 7 -9Q8 -3 0 -3Q-6 -3 -7 -9" fill={colors.skinShade} opacity=".58"/>
              <path d="M-6 -40Q-4 -31 -12 -32M2 -40Q4 -33 -3 -33M8 -38Q9 -32 4 -33M13 -35Q14 -30 10 -31M16 -30L14 -29" fill="none" stroke={ink} strokeWidth="1.25"/>
              </>}
            </g>;
          })}
          {!pose.lift && [-1,1].map(sign => <ActionArm rear={direction === 'B'} sleeve={sleeve} key={sign} sign={sign} side={false} part="forearm" pose={pose} colors={colors}/>)}
          <g transform={tilt}>
          <Head portrait={portrait} colors={colors} rear={direction === 'B' && look.hair}/>
          {direction === 'F' && <Expression subtle={look.gender === 'male'} portrait={portrait} colors={colors} blink={pose.blink > 0.5 || pose.bow > .55 || pose.cheer > .68} />}
          {direction==='F' && <Beard look={look}/>}
          {direction==='B' && <Headwear gear={{ear:look.gear?.ear}} rear/>}
          {look.hair && <Hair {...hair} layer={direction === 'F' ? 'front' : 'back'}/>}
          <Headwear gear={direction==='B'?{hat:look.gear?.hat}:look.gear} rear={direction==='B'}/>
          </g>
          {direction === 'F' && pose.lift > 0 && <ActionArm sleeve={sleeve} sign={1} side={false} part="forearm" pose={pose} colors={colors}/>}
        </>
      )}
      </g>
    </svg>
  );
}

// Round the shoulder into the arm tangent and let the axilla rise with the elbow.
function Shoulder({ pose, sign, colors, dressed }: { pose: Pose; sign: number; colors: Palette; dressed: boolean }) {
  const { shoulder, elbowX, elbowY } = armPose(pose, sign, false);
  const slope = (elbowY - 198) / (elbowX - shoulder);
  const normal = 10.75 * Math.hypot(1, slope);
  const outer = (x: number) => 198 + slope * (x - shoulder) - normal;
  const side = dressed ? 42 : 40;
  const inner = 198 + slope * (side - shoulder) + normal;
  const opening = Math.max(0, Math.min(1, (.8 - slope) * 2));
  const shoulderX = dressed ? 30 : 27;
  const edge = `M${shoulderX} 186C42 185 46 ${outer(46)} 54 ${outer(54)}`;
  const underarm = `M${side+5*opening} ${inner+5*slope*opening}Q${side} ${inner} ${side} ${inner+5*opening}`;
  return <g transform={`scale(${sign} 1)`} fill={colors.skin}>
    <path d={`${edge}L51 ${outer(51)+5}L${side+6} ${inner+6*slope-2}Q${side} ${inner-1} ${side} ${inner+3}L20 ${inner+3}V186Z`}/>
    <path d={`${edge}${underarm}`} fill="none" stroke={ink} strokeWidth="2.7"/>
  </g>;
}

export function Clothing({ colors, direction, look, pose }: { pose: Pose; colors: Palette; direction: BaseDirection; look: BaseLook }) {
  const side = direction === 'L' || direction === 'R';
  const sleeved = look.sleeve === 'short' || look.sleeve === 'long';
  const armhole = (sign: number) => {
    const { shoulder, elbowX, elbowY } = armPose(pose, sign, false);
    return 209 + 12 * Math.min(1, Math.max(0, (elbowY - 198) / (elbowX - shoulder)));
  };
  const neckline = direction === 'B' ? 'Q0 192 -15 184Z' : 'Q0 214 -15 184Z';
  const tucked = tuckedHem(look);
  const top = look.top && <g data-part="top">
      {sleeved && !side ? <>
        <path fill={colors.top} stroke="none" d={`M-15 184L-26 185L-42 210L-44 259Q0 268 44 259L42 210L26 185L15 184${neckline}`}/>
        <path d={`M-36 185L-15 184${direction === 'B' ? 'Q0 192' : 'Q0 214'} 15 184L36 185`} fill="none"/>
        {[-1,1].map(sign => {
          const { shoulder, elbowX, elbowY } = armPose(pose, sign, false);
          const slope = (elbowY - 198) / (elbowX - shoulder);
          const scale = Math.hypot(1, slope);
          const joinX = 42;
          const seam = 198 + (joinX - shoulder) * slope + (look.sleeve === 'short' ? 14 : 13) * scale;
          return <g key={sign} transform={`scale(${sign} 1)`}>
            <path d={`M23 186L36 186L42 ${198 + slope*6 - 10}L${joinX} ${Math.min(226, seam-5)}L${joinX} ${Math.min(231,seam)}L42 246L27 231Z`} fill={colors.top} stroke="none"/>
            <path d={`M42 ${seam}L44 259`} fill="none"/>
          </g>;
        })}
      </> : <path fill={colors.top} d={side
        ? 'M-19 183Q-39 200 -35 260H30L27 206Q24 189 15 183Z'
        : `M-15 184L-30 185C-29 204 -34 ${armhole(-1)-4} -42 ${armhole(-1)}Q-39 240 -45 259Q0 268 45 259Q39 240 42 ${armhole(1)}C34 ${armhole(1)-4} 29 204 30 185L15 184` + neckline} />}
      {sleeved && !side && <path d="M-44 259Q0 268 44 259" fill="none"/>}
      {['邮局','冬夜','诊室'].includes(look.topId ?? '') && !tucked && <g>
        <path d={side?'M-34 244L-40 280H35L29 244':'M-43 244L-52 280L-4 283L0 267L4 283L52 280L43 244'} fill={colors.top}/>
        <path d={side?'M-34 251H28':'M-42 251H42'} stroke={colors.hairOutline} opacity=".6" strokeWidth="6"/>
      </g>}
      <TopDetail look={look} direction={direction}/>
      </g>;
  return (
    <g stroke={ink} strokeWidth="2.7">
      {tucked && top}
      {look.skirt && side && <ProfileBottom direction={direction} look={look} colors={colors} sit={pose.sit}/>}
      {look.skirt && direction === 'B' && pose.sit > .85 ? <SeatedBack look={look} colors={colors}/> :
      <g transform={side ? undefined : `translate(0 251) scale(1 ${bottomScale(look.bottomId, pose.sit)}) translate(0 -251)`}>
      {look.skirt && !side && look.bottomId && look.bottomId !== 'pleats' && <Bottom look={look} direction={direction} pose={pose} colors={colors}/>}
      {look.skirt && !side && (!look.bottomId || look.bottomId === 'pleats') && <g data-part="skirt">
      <path fill={colors.skirt} d={side
        ? 'M-35 243H30L46 291Q0 303 -49 291Z'
        : 'M-44 251Q0 259 44 251L64 292Q0 307 -64 292Z'} />
      <path fill="none" stroke={colors.skirtTrim} strokeWidth="2" d={side
        ? 'M-35 251H30M-44 286Q0 296 41 286'
        : 'M-44 259Q0 267 44 259M-58 286Q0 300 58 286'} />
      <path fill="none" stroke={colors.skirtShade} strokeWidth="2" d={side
        ? 'M-21 259L-28 285M18 259L24 285'
        : 'M-29 265L-39 287M-10 268L-14 290M10 268L14 290M29 265L39 287'} />
      </g>}
      </g>}
      {!tucked && top}
    </g>
  );
}

function lowerBody(pose: Pose, rear: boolean) {
  if (rear && pose.sit > .85) return 'Q-52 290 -25 289H25Q52 290 39 245';
  const leg = (sign: number) => {
    const leg = frontLeg(pose, sign);
    const { x, knee } = leg;
    const foot = leg.foot - (rear ? 12 * pose.sit : 0);
    const ankle = leg.ankle - (rear ? 7 * pose.sit : 0);
    const outside = `${x + sign * 10} ${ankle}`;
    const inside = `${x - sign * 10} ${ankle}`;
    const toe = x + sign * ((rear ? 13 : 20) - 9 * pose.sit);
    const sole = `Q${toe - 2} ${foot} ${x+2} ${foot}Q${x+16} ${foot} ${inside}`;
    return sign < 0
      ? `Q-46 275 ${-45 - 10 * pose.crouch} ${knee}L${outside}L${toe} ${foot - 9}${sole}L-7 286`
      : `H7L${inside}Q${x - 16} ${foot} ${x} ${foot}Q${toe + 2} ${foot} ${toe} ${foot - 9}L${outside}L${45 + 10 * pose.crouch} ${knee}Q46 275 39 245`;
  };
  return leg(-1) + leg(1);
}

function armContour(right: boolean) {
  return right ? 'L39 214Q32 192 16 185' : 'M-15 165L-16 185Q-32 192 -39 214L-39 245';
}

function Back({ colors, pose, sleeve, dressed }: { dressed: boolean; sleeve: BaseLook['sleeve']; colors: Palette; pose: Pose }) {
  return (
    <g data-part="back">
      <g data-part="silhouette">
        <path d={`${armContour(false)}${active(pose) || pose.sit || pose.step || pose.swing ? lowerBody(pose, true) : 'Q-47 277 -39 323Q-46 346 -34 346H-22Q-14 346 -20 322L-7 286H7L20 322Q14 346 22 346H34Q46 346 39 323Q47 277 39 245'}${armContour(true)}L15 165Z`} fill={colors.skin} stroke={ink} strokeWidth="2.7"/>
        <path d="M-14 177V187Q0 194 14 187V177Z" fill={colors.skinShade}/>
      </g>
      {[-1,1].map(sign => <ActionArm sleeve={sleeve} key={sign} sign={sign} side={false} rear pose={pose} colors={colors}/>)}
      <g data-part="briefs">
        <path d="M-41 247Q0 252 41 247L43 265Q20 269 8 286H-8Q-20 269 -43 265Z" fill="#70899d" stroke={ink} strokeWidth="2.5"/>
        <path d="M-39 254Q0 259 39 254" fill="none" stroke="#eef6f6" strokeWidth="1.6"/>
      </g>
      {(!sleeve || sleeve === 'none') && [-1,1].map(sign =>
        <Shoulder key={sign} sign={sign} colors={colors} dressed={dressed} pose={pose}/>)}
      {!dressed && <g data-part="tank">
        <path d="M-18 185L-27 186Q-26 211 -40 218V249Q0 254 40 249V218Q26 211 27 186L18 185Q0 197 -18 185Z" fill="#a3b9c6" stroke={ink} strokeWidth="2.5"/>
        <path d="M-37 243Q0 248 37 243" fill="none" stroke="#eef6f6" strokeWidth="1.7"/>
        <path d="M-18 189Q0 201 18 189" fill="none" stroke="#eef6f6" strokeWidth="1.7"/>
      </g>}
    </g>
  );
}

function Body({ colors, sleeve, pose, dressed }: { dressed: boolean; pose: Pose; colors: Palette; sleeve: BaseLook['sleeve'] }) {
  return (
    <g data-part="body">
      <g data-part="silhouette">
        <path d={`${armContour(false)}${lowerBody(pose, false)}${armContour(true)}L15 165Z`} fill={colors.skin} stroke={ink} strokeWidth="2.7"/>
        <path d="M-14 177V187Q0 194 14 187V177Z" fill={colors.skinShade}/>
      </g>
      {[-1,1].map(sign => {
        const {x, foot} = frontLeg(pose, sign);
        return <g key={sign} data-part="toes" opacity={1-pose.sit} transform={`translate(${x} ${foot}) scale(${sign} 1)`}>
          <path d="M5 -1Q6 -4 5 -5M11 -2L11 -5M16 -4L15 -6" stroke={ink} strokeWidth="1.1" opacity=".76" fill="none"/>
        </g>;
      })}
      {[-1,1].map(sign => <ActionArm sleeve={sleeve} key={sign} sign={sign} side={false} part="upper" pose={pose} colors={colors}/>)}
      <g data-part="briefs">
        <path d="M-41 247Q0 252 41 247L43 265Q20 269 8 286H-8Q-20 269 -43 265Z" fill="#70899d" stroke={ink} strokeWidth="2.5"/>
        <path d="M-39 254Q0 259 39 254" fill="none" stroke="#eef6f6" strokeWidth="1.6"/>
      </g>
      {(!sleeve || sleeve === 'none') && [-1,1].map(sign =>
        <Shoulder key={sign} sign={sign} colors={colors} dressed={dressed} pose={pose}/>)}
      {!dressed && <g data-part="tank">
        <path d="M-18 185L-27 186Q-26 211 -40 218V249Q0 254 40 249V218Q26 211 27 186L18 185Q0 219 -18 185Z" fill="#a3b9c6" stroke={ink} strokeWidth="2.5"/>
        <path d="M-37 243Q0 248 37 243" fill="none" stroke="#eef6f6" strokeWidth="1.7"/>
        <path d="M-20 190Q0 223 20 190" fill="none" stroke="#eef6f6" strokeWidth="1.7"/>
      </g>}
    </g>
  );
}

export function Head({ portrait, colors, rear }: { portrait: Portrait; colors: Palette; rear: boolean }) {
  return (
    <g data-part="head">
      <ellipse cx="-74" cy="125" rx="14" ry="17" fill={colors.skin} stroke={ink} strokeWidth="2.7"/>
      <path d="M-82 126Q-80 115 -71 129Q-77 127 -76 135" fill={colors.skinShade}/>
      <g transform="scale(-1 1)">
        <ellipse cx="-74" cy="125" rx="14" ry="17" fill={colors.skin} stroke={ink} strokeWidth="2.7"/>
        <path d="M-82 126Q-80 115 -71 129Q-77 127 -76 135" fill={colors.skinShade}/>
      </g>
      <path d={`M0 15C-59 15 -85 59 -77 123${rear ? 'Q-68 155 -20 163L-16 185H16L20 163Q68 155 77 123' : faces[portrait.face][1]}C85 59 59 15 0 15Z`} fill={colors.skin} stroke={ink} strokeWidth="3.2"/>
      <path d="M-74 94Q-64 25 8 20Q-61 16 -74 94" fill={colors.skinLight}/>
    </g>
  );
}

export function Expression({ portrait, colors, blink, subtle }: { subtle: boolean; portrait: Portrait; colors: Palette; blink: boolean }) {
  return (
    <g data-part="expression">
      {[-1, 1].map(sign => (
        <g key={sign} transform={`translate(${sign * 34} 121) scale(${-sign} 1)`}>
          <Eye detail={portrait} index={portrait.eyes} colors={colors} blink={blink}/>
          <path d={brows[portrait.brows][1]} fill="none" stroke={colors.hairShade} strokeWidth={brows[portrait.brows][2]}/>
        </g>
      ))}
      <g opacity={subtle ? .18 : 1}>
      <ellipse cx="-52" cy="142" rx="13" ry="6" fill="#ffad9e" stroke={ink} strokeWidth="0"/>
      <path d="M-59 143L-56 139M-53 144L-50 140M-47 144L-44 140" fill="none" stroke="#e97d78" strokeWidth="1.1"/>
      <g transform="scale(-1 1)">
        <ellipse cx="-52" cy="142" rx="13" ry="6" fill="#ffad9e" stroke={ink} strokeWidth="0"/>
        <path d="M-59 143L-56 139M-53 144L-50 140M-47 144L-44 140" fill="none" stroke="#e97d78" strokeWidth="1.1"/>
      </g>
      </g>
      <path d="M-2 135L1 134" fill="none" stroke="#ed9b8c" strokeWidth="1.6"/>
      <path d={smiles[portrait.smile][1]} fill="none" stroke={ink} strokeWidth="1.8"/>
    </g>
  );
}

function ProfileFace({ portrait, colors }: { portrait: Portrait; colors: Palette }) {
  return (
    <g data-part="profile">
      <path d={`M-79 126C-93 60 -58 15 0 15C56 15 87 51 85 100Q85 144 41 160L9 170${faces[portrait.face][2]}Q-91 139 -79 126Z`} fill={colors.skin} stroke={ink} strokeWidth="3.2"/>
      <path d="M-75 91Q-66 25 8 20Q-61 16 -75 91" fill={colors.skinLight}/>
    </g>
  );
}

function SideExpression({ portrait, colors, blink, subtle }: { subtle: boolean; blink: boolean; portrait: Portrait; colors: Palette }) {
  return (
    <g data-part="side-expression">
      <g opacity={subtle ? .18 : 1}>
      <ellipse cx="-54" cy="144" rx="13" ry="6" fill="#ffab9b" stroke={ink} strokeWidth="0"/>
      <path d="M-60 145L-57 141M-54 145L-51 141M-48 145L-45 141" fill="none" stroke="#ed9b8c" strokeWidth="1"/>
      </g>
      <path transform="translate(-67 3) scale(.55 1)" d={smiles[portrait.smile][1]} fill="none" stroke={ink} strokeWidth="1.8"/>
      <g transform="translate(-58 121) scale(-.68 .94)">
        <Eye detail={portrait} index={portrait.eyes} colors={colors} blink={blink}/>
        <path d={brows[portrait.brows][1]} fill="none" stroke={colors.hairShade} strokeWidth={brows[portrait.brows][2]}/>
      </g>
    </g>
  );
}

function Profile({ colors, look, pose, direction }: { direction: BaseDirection; pose: Pose; colors: Palette; look: BaseLook }) {
  return (
    <g data-part="side">
      <ActionArm sleeve={look.top ? look.sleeve : undefined} colors={colors} pose={pose} side sign={-1}/>
      {[-1, 1].map(sign => <ProfileLeg gear={look.gear} denim={look.bottomId !== 'pants'} pants={look.skirt && longLeg(look.bottomId)} key={sign} sign={sign} pose={pose} colors={colors}/>)}
      <g data-part="side-torso">
        <path d="M-13 160L-16 192H15L13 160Z" fill={colors.skin} stroke={ink} strokeWidth="2.7"/>
        <g data-part="briefs">
          <path d={look.skirt ? "M-31 244L-30 256H27L26 244Z" : "M-31 244L-27 280Q-4 254 27 276L26 244Z"} fill="#70899d" stroke={ink} strokeWidth="2.7"/>
        </g>
        <g data-part="tank">
          <path d="M-17 185Q-35 196 -33 249H27L25 206Q23 190 14 185Z" fill="#a3b9c6" stroke={ink} strokeWidth="2.7"/>
          <path d="M-30 243H24" fill="none" stroke="#eef6f6" strokeWidth="1.6"/>
        </g>
      </g>
      <Clothing pose={pose} colors={colors} direction={direction} look={look} />


    </g>
  );
}
