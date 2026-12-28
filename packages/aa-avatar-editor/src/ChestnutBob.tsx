import type { Palette } from './wardrobe';

export function Fringe({ colors }: { colors: Palette }) {
  return (
    <g data-part="Fringe">
      <path d="M-77 139C-75 96 -9 93 -11 42Q9 61 -5 85Q24 69 16 52Q38 68 34 86Q53 82 48 64Q74 91 75 134Q109 62 60 30Q21 -2 -27 16Q-90 24 -92 92Q-93 123 -77 139Z" fill={colors.hair} stroke="#351e27" strokeWidth="3.7"/>
      <path d="M-78 75Q-50 9 11 22Q-50 25 -78 75M24 21Q78 29 84 83Q69 36 24 21" fill={colors.hairLight}/>
      <path d="M-68 64Q-53 39 -20 36L-36 44L-29 43L-45 54L-43 48L-55 57L-54 53Z M29 35Q58 38 68 60L50 46L54 53L35 41L42 42Z" fill={colors.hairLight}/>
      <path d="M-65 57L-56 49M-51 46L-48 44M38 29Q54 35 60 43" fill="none" stroke={colors.hairGlint} strokeWidth="2.6"/>
      <ellipse cx="65" cy="49" rx="2" ry="1.5" fill="#fffaf4"/>
      <path d="M-82 92Q-77 59 -52 39M-76 114Q-75 91 -56 74M69 56Q79 69 80 90M-38 30Q-16 20 1 22" fill="none" stroke={colors.hairShade} strokeWidth="1"/>
      <path d="M-77 78L-61 64M-72 84L-57 70" fill="none" stroke="#fff2cc" strokeWidth="3"/>
      <g transform="scale(-1 1)">
      <path d="M-77 78L-61 64M-72 84L-57 70" fill="none" stroke="#fff2cc" strokeWidth="3"/>
      </g>
    </g>
  );
}

export function Behind({ colors }: { colors: Palette }) {
  return (
    <g data-part="Behind">
      <path d="M-88 89Q-109 174 -69 189L-74 176Q-44 203 0 188Q78 208 91 164L83 171Q103 139 88 88Z" fill={colors.hair} stroke="#351e27" strokeWidth="3.8"/>
    </g>
  );
}

export function BackHair({ colors }: { colors: Palette }) {
  return (
    <g data-part="BackHair">
      <path d="M0 11C-69 7 -93 62 -86 115Q-85 151 -95 160L-84 156Q-82 197 -17 188L-26 183Q44 200 78 174L75 183Q98 171 88 132C79 99 111 24 17 12Z" fill={colors.hair} stroke="#351e27" strokeWidth="3.7"/>
      <path d="M-84 147Q-80 181 -51 179Q-73 162 -65 128Q-64 177 -20 181L-30 170Q5 189 37 181L25 175Q65 176 66 122Q80 154 56 178Q80 170 85 146Q87 192 13 188L-25 182Q-83 195 -84 147" fill={colors.hairShade}/>
      <path d="M-78 79Q-66 18 0 19Q-55 28 -78 79M14 18Q66 17 78 82Q63 33 14 18M-73 77Q-42 47 9 55L-22 60L-16 62L-43 68L-36 62L-53 67L-63 75L-62 70ZM17 54Q48 51 70 76L51 66L56 73L33 61L36 66Z" fill={colors.hairLight}/>
      <path d="M-63 62L-52 55M-46 52L-43 51M38 28Q55 34 63 48" fill="none" stroke="#ffdab8" strokeWidth="2.5"/>
      <path d="M-47 41Q-80 72 -73 122Q-70 154 -81 159M-38 91Q-55 142 -33 168M-9 121Q-19 160 -5 175" fill="none" stroke={colors.hairShade} strokeWidth="1.3"/>
      <g transform="scale(-1 1)">
      <path d="M-47 41Q-80 72 -73 122Q-70 154 -81 159M-38 91Q-55 142 -33 168M-9 121Q-19 160 -5 175" fill="none" stroke={colors.hairShade} strokeWidth="1.3"/>
      </g>
    </g>
  );
}

export function SideHair({ colors }: { colors: Palette }) {
  return (
    <g data-part="SideHair">
      <path d="M-91 112Q-103 67 -63 32C-14 -8 79 6 85 87Q87 146 98 159L85 152Q83 192 21 189L30 183Q1 192 -23 181Q-4 164 3 137L1 111Q-14 110 -18 128L-29 150Q-41 134 -36 78L-53 93L-46 65Q-53 87 -91 112Z" fill={colors.hair} stroke="#351e27" strokeWidth="3.6"/>
      <path d="M12 143Q-4 172 -17 180Q28 175 36 135Q42 164 26 178Q72 176 72 119Q92 193 27 185L33 178L-12 183Z" fill={colors.hairShade}/>
      <path d="M-82 76Q-56 11 14 21Q-49 24 -82 76M23 25Q70 33 78 93Q63 39 23 25M-28 55Q9 33 53 61L34 55L41 62L16 53L23 59L4 55L-9 59L-4 53Z" fill={colors.hairLight}/>
      <path d="M-14 33L0 30M5 30L9 30M32 51L40 54" fill="none" stroke="#ffe2c9" strokeWidth="2.7"/>
      <path d="M-74 83Q-66 59 -44 46M40 39Q73 67 67 111M-26 68L-20 103" fill="none" stroke={colors.hairShade} strokeWidth="1.2"/>
      <path d="M-26 71L-5 84M-28 80L-9 92" fill="none" stroke="#fff2cc" strokeWidth="3"/>
    </g>
  );
}
