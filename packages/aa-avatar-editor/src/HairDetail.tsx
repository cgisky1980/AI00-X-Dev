import { useId } from 'react';
import type { Palette } from './wardrobe';

// Each fringe follows its own parting. Closed slivers taper into the base colour.
const fringe: Record<string, string> = {
  fade: 'M-36 26Q-16 52 54 51Q-4 57 -36 26M-29 22Q9 39 36 37Q3 43 -29 22M-39 31Q-42 53 -73 66Q-46 49 -39 31M-70 76L-80 86L-78 70Z',
  rookie: 'M-21 21Q-59 38 -54 83Q-53 46 -21 21M-2 26Q-10 61 -33 72Q-14 56 -2 26M24 28Q21 68 -13 91Q15 64 24 28M33 34Q51 43 51 81Q59 46 33 34M-21 20Q-53 15 -71 42Q-51 23 -21 20',
  ranger: 'M-60 51Q-76 92 -72 135Q-84 97 -60 51M-17 28Q-11 43 -25 76Q-8 58 -17 28M5 21Q37 16 62 56Q43 18 5 21M52 47Q76 66 73 127Q85 80 52 47',
  poet: 'M28 14Q-32 8 -70 70Q-37 16 28 14M31 19Q-25 68 -60 81Q-8 63 31 19M37 25Q64 33 72 81Q69 32 37 25M-60 90Q-88 153 -49 228Q-81 146 -60 90M63 85Q89 143 55 208Q96 146 63 85',
  ronin: 'M-9 25Q-37 65 -75 68Q-33 70 -9 25M2 28Q30 60 77 59Q27 67 2 28M-7 14Q-19 33 -51 39Q-18 29 -7 14M-70 65Q-84 101 -61 146Q-78 96 -70 65',
  jade: 'M36 23Q-2 74 -63 78Q-15 80 36 23M20 23Q-28 33 -55 58Q-36 32 20 23M39 28Q42 67 73 79Q49 61 39 28M29 14Q64 19 75 50Q61 24 29 14',
  chestnut: 'M-13 25Q-8 65 -62 91Q-2 69 -13 25M-21 31Q-57 41 -71 82Q-50 41 -21 31M0 29Q21 52 4 74Q29 54 0 29M22 38Q44 54 40 77Q50 55 22 38M48 41Q81 71 78 113Q88 62 48 41',
  fin: 'M-21 22Q-46 47 -38 77Q-50 51 -21 22M-6 27Q-24 59 -17 81Q-30 54 -6 27M5 30Q38 46 36 78Q45 47 5 30M62 56Q92 158 102 171Q80 153 62 56',
  rain: 'M-12 18Q-58 42 -50 77Q-54 42 -12 18M-3 22Q-24 39 -19 72Q-14 37 -3 22M8 21Q26 47 9 76Q35 48 8 21M32 31Q59 51 52 76Q66 48 32 31',
  fall: 'M0 16Q-25 62 -68 71Q-25 70 0 16M9 22Q29 46 65 62Q25 55 9 22M-7 17Q-49 16 -68 59Q-45 23 -7 17M15 17Q64 17 75 68Q60 23 15 17',
  idol: 'M-9 22Q-32 29 -45 75Q-41 40 -9 22M14 26Q21 42 33 72Q32 38 14 26M-3 20Q-12 42 -3 80Q-17 49 -3 20M-17 21Q-57 23 -78 67Q-53 31 -17 21M30 19Q61 26 77 69Q60 36 30 19',
};

const ends: Record<string, string> = {
  fade: 'M0 128Q57 129 88 80L88 155H0ZM15 115Q53 117 78 88Q56 121 15 115',
  rookie: 'M19 86Q34 121 60 130L50 110L78 133L65 98Q91 120 86 151Q44 152 19 86',
  ranger: 'M65 101Q71 159 94 169L73 162Q71 185 81 201Q47 166 65 101M22 128Q26 183 43 201Q21 191 22 128',
  poet: 'M34 94C46 179 39 239 11 272Q58 231 34 94M65 129Q65 207 79 255Q58 225 65 129',
  ronin: 'M73 129Q49 190 80 224Q39 199 73 129M17 121Q34 183 19 221Q41 185 17 121',
  jade: 'M6 38Q35 102 80 102Q36 118 6 38M14 30Q49 67 73 62Q45 75 14 30',
  chestnut: 'M72 96Q91 151 50 179Q81 149 72 96M30 89Q16 157 41 183Q8 165 30 89',
  fin: 'M50 102Q62 170 108 176Q61 189 50 102M23 121Q29 168 60 185Q20 173 23 121',
  rain: 'M61 101Q76 206 54 267Q68 195 61 101M25 168Q13 239 28 275Q7 251 25 168',
  fall: 'M76 91C57 151 124 145 82 215Q49 257 109 267Q71 264 96 216C137 151 68 156 76 91M15 108C76 163 9 204 51 261C-3 216 65 161 15 108',
  idol: 'M5 67Q33 102 75 82Q42 116 5 67M7 133Q48 120 74 92Q58 125 7 133',
};

export function HairDetail({ colors: c, name, view, length }: {
  colors: Palette; name: string; view: string; length: number;
}) {
  const id = useId();
  const side = view === 'side';
  const front = view === 'front';
  const tied = ['jade','ronin','idol'].includes(name);
  const waves = name === 'fall';
  const h = length;
  const flow = side
    ? tied ? 'M-77 57Q-20 65 38 23Q-5 68 -77 57M-24 92Q22 84 58 39Q30 87 -24 92M23 147Q71 112 72 54Q77 113 23 147'
      : 'M-76 70Q-54 21 -7 21Q-57 17 -76 70M-35 62Q-22 90 -29 124Q-14 94 -35 62M-4 28Q37 63 30 121Q46 63 -4 28M37 35Q81 76 63 137Q86 83 37 35'
    : tied ? 'M-79 103Q-33 95 0 31Q-25 104 -79 103M75 119Q22 95 5 38Q20 104 75 119M-49 40Q-9 37 6 12Q-6 42 -49 40'
      : 'M-73 91Q-70 31 -16 21Q-76 28 -73 91M-16 30Q-58 68 -44 121Q-50 65 -16 30M5 21Q39 49 30 103Q49 53 5 21M44 36Q77 72 68 125Q85 70 44 36';
  const light = `url(#${id})`;
  return <g stroke="none">
    <defs>
      <radialGradient id={id}>
        <stop stopColor={c.hairGlint} stopOpacity=".36"/>
        <stop offset="1" stopColor={c.hairLight} stopOpacity="0"/>
      </radialGradient>
    </defs>
    <g fill={light}>
      <ellipse rx="43" ry="21" transform={side ? 'translate(-48 50) rotate(-31)' : 'translate(-43 48) rotate(-24)'}/>
      <ellipse rx="36" ry="24" transform={side ? 'translate(48 73) rotate(48)' : 'translate(47 45) rotate(36)'}/>
      {h > 185 && <ellipse cx={side ? 60 : 0} cy={h*.69} rx="68" ry="39" opacity=".62"/>}
    </g>
    {front && !tied && <path fill={c.hairShade} opacity=".32" d={name === 'poet' || name === 'fade'
      ? 'M29 22Q-15 77 -79 84L-77 127Q-12 83 29 22M37 24Q45 73 77 83L80 105Q35 71 37 24'
      : 'M-5 28Q-43 78 -89 62L-86 133Q-77 78 -48 74Q-14 63 -5 28M17 25Q39 77 82 72L86 115Q36 93 17 25'}/>}
    <path d={front ? fringe[name] : flow} fill={c.hairShade} opacity=".85"/>
    <path d={side ? 'M-71 53Q-58 40 -46 39Q-54 41 -71 53M40 57Q55 68 59 84Q53 72 40 57' : 'M-62 52Q-51 41 -31 37Q-47 42 -62 52M-48 48L-37 43L-40 46ZM38 38Q53 42 60 55Q51 45 38 38'} fill={c.hairGlint} opacity=".36"/>
    {!front && (side ? [1] : [-1,1]).map(sign => <g key={sign} transform={`scale(${sign} 1)`}>
      <path fill={c.hairShade} opacity=".57" d={side && tied ? undefined : ends[name]}/>
      {!tied && <path fill={c.hairShade} opacity=".32" d={waves
        ? 'M68 89C38 165 110 159 70 214Q41 253 83 275Q52 248 84 211C119 166 54 144 68 89'
        : `M78 77Q85 ${h-42} 48 ${h-4}Q77 ${h-45} 78 77M28 90Q14 ${h-42} 42 ${h}Q24 ${h-47} 28 90`}/> }
      {h > 182 && <path fill={c.hairLight} opacity=".6" d={`M54 107Q74 158 48 ${h-22}Q81 164 54 107`}/>}
    </g>)}
  </g>;
}
