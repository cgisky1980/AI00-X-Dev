import { ActionArm, active, ProfileLeg } from './ActionLimbs';
import { Eye } from './Eye';
import { faces, brows, smiles, neutral, type Portrait } from './portrait';
import { Hair } from './HairLayer';
import { hairStyle } from './hair';

import { samplePose, type Pose } from './motion';
export type BaseDirection = 'F' | 'B' | 'L' | 'R';
import { palette, type BaseLook, type Palette } from './wardrobe';

// Approved B proportions. Keep the origin on the body centerline for wearable layers.
export function BaseAvatar({ direction, look, pose = samplePose('still', 0), portraitOnly = false }: {
  direction: BaseDirection; look: BaseLook; pose?: Pose; portraitOnly?: boolean;
}) {
  const portrait = look.portrait ?? neutral;
  const colors = palette(look.dyes);
  const hair = { colors, style: hairStyle(look.hairId), swing: pose.hairSwing, tailSwing: pose.tailSwing };
  const side = direction === 'L' || direction === 'R';
  const { lift, sway } = pose;
  const tilt = `translate(${side ? -pose.run * 7 - pose.crouch * 6 : 0} ${pose.rise}) rotate(${side ? pose.nod - 5 * pose.crouch - 3 * pose.run : pose.nod} 0 175)`;
  return (
    <svg viewBox={portraitOnly ? '-165 -28 330 330' : '-210 -48 420 420'} width="100%" height="100%" aria-hidden="true"
      strokeLinecap="round" strokeLinejoin="round" fill="#56454a">
      <g transform={`translate(0 ${pose.y + (look.hair && ['ballet','ronin','jade'].includes(hair.style.id) ? 28 * pose.flight : 0)})`}>
      {side ? (
        <g transform={direction === 'R' ? 'scale(-1 1)' : undefined}>
          {look.hair && <g transform={tilt}><Hair {...hair} layer="profileBack"/></g>}
          <Profile pose={pose} colors={colors} look={look} />
          <g transform={tilt}>
          <ProfileFace portrait={portrait} colors={colors} />
          <SideExpression blink={pose.blink > 0.5} portrait={portrait} colors={colors} />
          {look.hair && <Hair {...hair} layer="side" mirrored={direction === 'R'}/>}
          <g data-part="ear">
            <path d="M-9 116C-4 105 12 107 14 119C16 129 10 135 6 139Q0 145 -5 137" fill={colors.skin} stroke="#432834" strokeWidth="2.7"/>
            <path d="M-5 122C-2 113 8 114 8 122Q8 128 1 133Q3 126 -4 125Q1 121 4 123Q3 117 -5 122Z" fill="#e99286"/>
          </g>
          </g>
          {active(pose) && <ActionArm pose={pose} colors={colors} side sign={1}/>}
        </g>
      ) : (
        <>
          {look.hair && direction === 'F' && <g transform={tilt}><Hair {...hair} layer="behind"/></g>}
          {active(pose) && direction === 'B' && [-1,1].map(sign => <ActionArm key={sign} sign={sign} side={false} rear pose={pose} colors={colors}/>)}
          {direction === 'B' ? <Back pose={pose} colors={colors} /> : <Body pose={pose} colors={colors} lift={lift} sway={sway} />}
          <Clothing colors={colors} direction={direction} look={look} />
          {active(pose) && direction === 'F' && [-1,1].map(sign => <ActionArm key={sign} sign={sign} side={false} pose={pose} colors={colors}/>)}
          <g transform={tilt}>
          <Head portrait={portrait} colors={colors} rear={direction === 'B' && look.hair}/>
          {direction === 'F' && <Expression portrait={portrait} colors={colors} blink={pose.blink > 0.5} />}
          {look.hair && <Hair {...hair} layer={direction === 'F' ? 'front' : 'back'}/>}
          </g>
        </>
      )}
      </g>
    </svg>
  );
}

function Clothing({ colors, direction, look }: { colors: Palette; direction: BaseDirection; look: BaseLook }) {
  const side = direction === 'L' || direction === 'R';
  const neckline = direction === 'B' ? 'Q0 192 -15 184Z' : 'Q0 214 -15 184Z';
  return (
    <g stroke="#432834" strokeWidth="2.7">
      {look.top && <g data-part="top">
      <path fill={colors.top} d={side
        ? 'M-19 183Q-39 200 -35 251H30L27 206Q24 189 15 183Z'
        : 'M-15 184L-30 185Q-29 209 -42 217L-43 250Q0 259 43 250L42 217Q29 209 30 185L15 184' + neckline} />
      {direction === 'F' && <path fill="#fff6dc" stroke="none" d="M0 208L5 217L16 219L7 226L9 236L0 231L-9 236L-7 226L-16 219L-5 217Z" />}
      </g>}
      {look.skirt && <g data-part="skirt">
      <path fill={colors.skirt} d={side
        ? 'M-35 243H30L46 291Q0 303 -49 291Z'
        : 'M-44 242Q0 250 44 242L64 292Q0 307 -64 292Z'} />
      <path fill="none" stroke={colors.skirtTrim} strokeWidth="2" d={side
        ? 'M-35 251H30M-44 286Q0 296 41 286'
        : 'M-44 250Q0 258 44 250M-58 286Q0 300 58 286'} />
      <path fill="none" stroke={colors.skirtShade} strokeWidth="2" d={side
        ? 'M-21 259L-28 285M18 259L24 285'
        : 'M-29 257L-39 287M-10 260L-14 290M10 260L14 290M29 257L39 287'} />
      </g>}
    </g>
  );
}

function lowerBody(pose: Pose, rear: boolean) {
  const leg = (sign: number) => {
    const raise = 10 * pose.flight + Math.max(0, pose.swing * sign) * 13;
    const foot = 346 - 21 * pose.crouch - 33 * pose.sit - raise - Math.max(0, pose.y) * pose.run + (1 - pose.run) * 2 * pose.step ** 2;
    const x = sign * (29 + pose.sit * 8 + pose.step * 3);
    const knee = 308 - 9 * pose.crouch - pose.sit * 24 - raise * 0.5;
    const ankle = foot - 20 + 4 * pose.sit;
    const outside = `${x + sign * 10} ${ankle}`;
    const inside = `${x - sign * 10} ${ankle}`;
    const toe = x + sign * (rear ? 13 : 22);
    const sole = `Q${toe + sign * 6} ${foot} ${x} ${foot}Q${x - sign * 16} ${foot} ${inside}`;
    return sign < 0
      ? `Q-46 275 ${-45 - 10 * pose.crouch} ${knee}L${outside}L${toe} ${foot - 9}${sole}L-7 286`
      : `H7L${inside}Q${x - 16} ${foot} ${x} ${foot}Q${toe + 6} ${foot} ${toe} ${foot - 9}L${outside}L${45 + 10 * pose.crouch} ${knee}Q46 275 39 245`;
  };
  return leg(-1) + leg(1);
}

function armContour(pose: Pose, right: boolean) {
  if (active(pose)) return right ? 'L39 210Q43 184 16 185' : 'M-15 165L-16 185Q-43 184 -39 210L-39 245';
  const delta = (right ? 1 : -1) * pose.step * 7 - pose.sit * 8;
  const y = 249 + delta;
  return right
    ? `L39 218L57 ${y}q-5 10 2 14l5 6q9 4 14 -4q5 -8 -7 -19L55 212Q45 183 16 185`
    : `M-15 165L-16 185Q-45 183 -55 212L-71 ${y - 3}q-12 11 -7 19q5 8 14 4l5 -6q7 -4 2 -14L-39 218L-39 245`;
}

function Back({ colors, pose }: { colors: Palette; pose: Pose }) {
  return (
    <g data-part="back">
      <g data-part="silhouette">
        <path d={`${armContour(pose, false)}${active(pose) || pose.sit || pose.step || pose.swing ? lowerBody(pose, true) : 'Q-47 277 -39 323Q-46 346 -34 346H-22Q-14 346 -20 322L-7 286H7L20 322Q14 346 22 346H34Q46 346 39 323Q47 277 39 245'}${armContour(pose, true)}L15 165Z`} fill={colors.skin} stroke="#432834" strokeWidth="2.7"/>
        {!active(pose) && <g><path transform={`translate(0 ${-pose.step * 7 - pose.sit * 8})`} d="M-76 265L-72 261M-72 268L-68 264" fill="none" stroke="#432834" strokeWidth="1.1"/>
        <g transform="scale(-1 1)">
          <path transform={`translate(0 ${pose.step * 7 - pose.sit * 8})`} d="M-76 265L-72 261M-72 268L-68 264" fill="none" stroke="#432834" strokeWidth="1.1"/>
        </g>
        </g>}
        <path d="M-14 177V187Q0 194 14 187V177Z" fill={colors.skinShade}/>
      </g>
      <g data-part="briefs">
        <path d="M-41 247Q0 252 41 247L43 265Q20 269 8 286H-8Q-20 269 -43 265Z" fill="#70899d" stroke="#432834" strokeWidth="2.5"/>
        <path d="M-39 254Q0 259 39 254" fill="none" stroke="#eef6f6" strokeWidth="1.6"/>
      </g>
      <g data-part="tank">
        <path d="M-18 185L-27 186Q-26 211 -40 218V249Q0 254 40 249V218Q26 211 27 186L18 185Q0 197 -18 185Z" fill="#a3b9c6" stroke="#432834" strokeWidth="2.5"/>
        <path d="M-37 243Q0 248 37 243" fill="none" stroke="#eef6f6" strokeWidth="1.7"/>
        <path d="M-18 189Q0 201 18 189" fill="none" stroke="#eef6f6" strokeWidth="1.7"/>
      </g>
    </g>
  );
}

function Body({ colors, lift, sway, pose }: { pose: Pose; colors: Palette; lift: number; sway: number }) {
  // Elbow leads the wrist. The hand rotates about the end of the forearm.
  const angle = (-23 - 142 * lift + 12 * sway) * Math.PI / 180;
  const ex = 53 + 21 * lift;
  const ey = 222 - 13 * lift;
  const x = ex - 27 * Math.sin(angle);
  const y = ey + 27 * Math.cos(angle);
  const dx = 8 * Math.cos(angle);
  const dy = 8 * Math.sin(angle);
  const arm = lift ? `L39 218Q${ex - 6} ${ey + 16} ${ex + 9 * lift - 6} ${ey + 9}
    Q${ex + 18 * lift - 9} ${ey + 8} ${x - dx} ${y - dy}L${x + dx} ${y + dy}
    L${ex + 9 - 16 * lift} ${ey - 9}Q46 183 16 185` :
    armContour(pose, true);
  return (
    <g data-part="body">
      <g data-part="silhouette">
        <path d={`${armContour(pose, false)}${active(pose) || pose.sit || pose.step || pose.swing ? lowerBody(pose, false) : 'Q-47 277 -39 323L-48 334Q-53 346 -38 346H-23Q-15 345 -18 335L-19 317L-7 286H7L19 317L18 335Q15 345 23 346H38Q53 346 48 334L39 323Q47 277 39 245'}${arm}L15 165Z`} fill={colors.skin} stroke="#432834" strokeWidth="2.7"/>
        {!active(pose) && <g><path transform={`translate(0 ${-pose.step * 7 - pose.sit * 8})`} d="M-58 261Q-67 264 -62 254M-76 263L-73 265M-71 266L-69 267" fill="none" stroke="#432834" strokeWidth="1.1"/>
        {lift > 0 ? (
          <g transform={`translate(${x} ${y}) rotate(${angle * 180 / Math.PI + sway * 10})`}>
            <ellipse rx="7.6" ry="4" fill={colors.skin} />
            <path d="M-8 -2Q-15 5 -16 11Q-15 16 -10 12L-8 10L-8 23Q-6 29 -3 23L-2 15L0 26Q4 30 5 24L5 15L8 23Q12 26 12 20L10 12Q16 21 17 14L9 1L8 -2" fill={colors.skin} stroke="#432834" strokeWidth="2.5"/>
          </g>
        ) : <g transform="scale(-1 1)">
          <path transform={`translate(0 ${pose.step * 7 - pose.sit * 8})`} d="M-58 261Q-67 264 -62 254M-76 263L-73 265M-71 266L-69 267" fill="none" stroke="#432834" strokeWidth="1.1"/>
        </g>}
        </g>}
        <path d="M-14 177V187Q0 194 14 187V177Z" fill={colors.skinShade}/>
      </g>
      <g data-part="briefs">
        <path d="M-41 247Q0 252 41 247L43 265Q20 269 8 286H-8Q-20 269 -43 265Z" fill="#70899d" stroke="#432834" strokeWidth="2.5"/>
        <path d="M-39 254Q0 259 39 254" fill="none" stroke="#eef6f6" strokeWidth="1.6"/>
      </g>
      <g data-part="tank">
        <path d="M-18 185L-27 186Q-26 211 -40 218V249Q0 254 40 249V218Q26 211 27 186L18 185Q0 219 -18 185Z" fill="#a3b9c6" stroke="#432834" strokeWidth="2.5"/>
        <path d="M-37 243Q0 248 37 243" fill="none" stroke="#eef6f6" strokeWidth="1.7"/>
        <path d="M-20 190Q0 223 20 190" fill="none" stroke="#eef6f6" strokeWidth="1.7"/>
      </g>
    </g>
  );
}

function Head({ portrait, colors, rear }: { portrait: Portrait; colors: Palette; rear: boolean }) {
  return (
    <g data-part="head">
      <ellipse cx="-74" cy="125" rx="14" ry="17" fill={colors.skin} stroke="#432834" strokeWidth="2.7"/>
      <path d="M-82 126Q-80 115 -71 129Q-77 127 -76 135" fill={colors.skinShade}/>
      <g transform="scale(-1 1)">
        <ellipse cx="-74" cy="125" rx="14" ry="17" fill={colors.skin} stroke="#432834" strokeWidth="2.7"/>
        <path d="M-82 126Q-80 115 -71 129Q-77 127 -76 135" fill={colors.skinShade}/>
      </g>
      <path d={`M0 15C-59 15 -85 59 -77 123${rear ? 'Q-68 155 -20 163L-16 185H16L20 163Q68 155 77 123' : faces[portrait.face][1]}C85 59 59 15 0 15Z`} fill={colors.skin} stroke="#432834" strokeWidth="3.2"/>
      <path d="M-74 94Q-64 25 8 20Q-61 16 -74 94" fill={colors.skinLight}/>
    </g>
  );
}

function Expression({ portrait, colors, blink }: { portrait: Portrait; colors: Palette; blink: boolean }) {
  return (
    <g data-part="expression">
      {[-1, 1].map(sign => (
        <g key={sign} transform={`translate(${sign * 34} 121) scale(${-sign} 1)`}>
          <Eye detail={portrait} index={portrait.eyes} colors={colors} blink={blink}/>
          <path d={brows[portrait.brows][1]} fill="none" stroke={colors.hairShade} strokeWidth={brows[portrait.brows][2]}/>
        </g>
      ))}
      <ellipse cx="-52" cy="142" rx="13" ry="6" fill="#ffad9e" stroke="#351e27" strokeWidth="0"/>
      <path d="M-59 143L-56 139M-53 144L-50 140M-47 144L-44 140" fill="none" stroke="#e97d78" strokeWidth="1.1"/>
      <g transform="scale(-1 1)">
        <ellipse cx="-52" cy="142" rx="13" ry="6" fill="#ffad9e" stroke="#351e27" strokeWidth="0"/>
        <path d="M-59 143L-56 139M-53 144L-50 140M-47 144L-44 140" fill="none" stroke="#e97d78" strokeWidth="1.1"/>
      </g>
      <path d="M-2 135L1 134" fill="none" stroke="#ed9b8c" strokeWidth="1.6"/>
      <path d={smiles[portrait.smile][1]} fill="none" stroke="#351e27" strokeWidth="1.8"/>
    </g>
  );
}

function ProfileFace({ portrait, colors }: { portrait: Portrait; colors: Palette }) {
  return (
    <g data-part="profile">
      <path d={`M-79 126C-93 60 -58 15 0 15C56 15 87 51 85 100Q85 144 41 160L9 170${faces[portrait.face][2]}Q-91 139 -79 126Z`} fill={colors.skin} stroke="#432834" strokeWidth="3.2"/>
      <path d="M-75 91Q-66 25 8 20Q-61 16 -75 91" fill={colors.skinLight}/>
    </g>
  );
}

function SideExpression({ portrait, colors, blink }: { blink: boolean; portrait: Portrait; colors: Palette }) {
  return (
    <g data-part="side-expression">
      <ellipse cx="-54" cy="144" rx="13" ry="6" fill="#ffab9b" stroke="#351e27" strokeWidth="0"/>
      <path d="M-60 145L-57 141M-54 145L-51 141M-48 145L-45 141" fill="none" stroke="#ed9b8c" strokeWidth="1"/>
      <path transform="translate(-67 3) scale(.55 1)" d={smiles[portrait.smile][1]} fill="none" stroke="#351e27" strokeWidth="1.8"/>
      <g transform="translate(-58 121) scale(-.68 .94)">
        <Eye detail={portrait} index={portrait.eyes} colors={colors} blink={blink}/>
        <path d={brows[portrait.brows][1]} fill="none" stroke={colors.hairShade} strokeWidth={brows[portrait.brows][2]}/>
      </g>
    </g>
  );
}

function Profile({ colors, look, pose }: { pose: Pose; colors: Palette; look: BaseLook }) {
  return (
    <g data-part="side">
      {active(pose) && <ActionArm colors={colors} pose={pose} side sign={-1}/>}
      {[-1, 1].map(sign => active(pose) ? <ProfileLeg key={sign} sign={sign} pose={pose} colors={colors}/> : (
        <g key={sign} data-part="side-leg" transform={`translate(0 ${-Math.max(0, sign * pose.swing) * 9}) rotate(${sign * pose.step * 19 + pose.sit * 73} 0 274)`}>

        <path d="M-25 262Q-24 299 -17 316L-18 325L-36 334Q-45 344 -32 346H9Q19 346 14 333Q11 324 16 310L24 261Z" fill={colors.skin} stroke="#432834" strokeWidth="2.7"/>
        <path d="M-35 338L-32 341" fill="none" stroke={colors.skinShade} strokeWidth="1.2"/>
        </g>
      ))}
      <g data-part="side-torso">
        <path d="M-13 160L-16 192H15L13 160Z" fill={colors.skin} stroke="#432834" strokeWidth="2.7"/>
        <g data-part="briefs">
          <path d="M-31 244L-27 280Q-4 254 27 276L26 244Z" fill="#70899d" stroke="#432834" strokeWidth="2.7"/>
        </g>
        <g data-part="tank">
          <path d="M-17 185Q-35 196 -33 249H27L25 206Q23 190 14 185Z" fill="#a3b9c6" stroke="#432834" strokeWidth="2.7"/>
          <path d="M-30 243H24" fill="none" stroke="#eef6f6" strokeWidth="1.6"/>
        </g>
      </g>
      <Clothing colors={colors} direction="L" look={look} />
      {!active(pose) && <g data-part="side-arm" transform={`rotate(${-pose.step * 25 + pose.sit * 23} 0 202)`}>
        <path d="M-14 206Q-14 187 1 187Q17 188 13 210L6 248Q10 262 5 266Q-4 275 -13 265Q-20 257 -12 246Z" fill={colors.skin} stroke="#432834" strokeWidth="2.7"/>
        <path d="M-14 263Q-10 265 -9 255M-5 269L-5 265M0 268V265" fill="none" stroke="#432834" strokeWidth="1.2"/>
      </g>}

    </g>
  );
}
