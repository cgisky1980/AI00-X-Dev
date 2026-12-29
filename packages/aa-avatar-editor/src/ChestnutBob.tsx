import { HairDetail } from './HairDetail';
import { HairPaint } from './HairPaint';
import type { Palette } from './wardrobe';

export function Fringe({ colors }: { colors: Palette }) {
  return (
    <g data-part="Fringe">
      <HairPaint colors={colors} path="M-77 139C-75 96 -9 93 -11 42Q9 61 -5 85Q24 69 16 52Q38 68 34 86Q53 82 48 64Q74 91 75 134Q109 62 60 30Q21 -2 -27 16Q-90 24 -92 92Q-93 123 -77 139Z">
        <HairDetail colors={colors} name="chestnut" view="front" length={188}/>
      </HairPaint>
    </g>
  );
}

export function Behind({ colors }: { colors: Palette }) {
  return (
    <g data-part="Behind">
      <HairPaint colors={colors} path="M-88 89Q-109 174 -69 189L-74 176Q-44 203 0 188Q78 208 91 164L83 171Q103 139 88 88Z">
        <HairDetail colors={colors} name="chestnut" view="behind" length={188}/>
      </HairPaint>
    </g>
  );
}

export function BackHair({ colors }: { colors: Palette }) {
  return (
    <g data-part="BackHair">
      <HairPaint colors={colors} path="M0 11C-69 7 -93 62 -86 115Q-85 151 -95 160L-84 156Q-82 197 -17 188L-26 183Q44 200 78 174L75 183Q98 171 88 132C79 99 111 24 17 12Z">
        <HairDetail colors={colors} name="chestnut" view="back" length={188}/>
      </HairPaint>
    </g>
  );
}

export function SideHair({ colors }: { colors: Palette }) {
  return (
    <g data-part="SideHair">
      <HairPaint colors={colors} path="M-91 112Q-103 67 -63 32C-14 -8 79 6 85 87Q87 146 98 159L85 152Q83 192 21 189L30 183Q1 192 -23 181Q-4 164 3 137L1 111Q-14 110 -18 128L-29 150Q-41 134 -36 78L-53 93L-46 65Q-53 87 -91 112Z">
        <HairDetail colors={colors} name="chestnut" view="side" length={188}/>
      </HairPaint>
    </g>
  );
}
