import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { celestialPosition } from '../../landscape/celestialPositions';
import { meadowRandom } from '../../landscape/seasons';
import valley from './valley.webp';
import valleyNight from './valley-night.webp';
import waterfall from './cliff.webp';
import waterfallNight from './cliff-night.webp';
import mist from './valley-mist.webp';
import './DefaultBackground.css';

function nightAmount() {
  const { isDay, elevation } = celestialPosition(new Date());
  const t = Math.max(0, Math.min(1, .5 + (isDay ? -1 : 1) * elevation * 1.3));
  return t * t * (3 - 2 * t);
}

const random = meadowRandom(831);
const stars = Array.from({ length: 138 }, () => ({
  x: random() * 1600, y: random() * 226, radius: .5 + random() * 1.2,
}));
const ripples = Array.from({ length: 86 }, () => ({
  x: random() * 1600, depth: random(), width: 9 + random() * 63,
  duration: 5 + random() * 8, delay: -random() * 14,
}));

// Shorter glints gather just below the distant bank, above the foreground grass.
const riverRipples = [...ripples, ...Array.from({ length: 32 }, () => ({
  x: random() * 1580, depth: .025 + random() * .36, width: 8 + random() * 36,
  duration: 4 + random() * 4, delay: -random() * 8,
}))];

// Follow the painted lip and narrow the outer strands inside the rock edges.
function Cascade() {
  return (
    <g>
      {Array.from({ length: 18 }, (_, i) => {
        const offset = (i - 8.5) * 2;
        return (
          <path key={i} d={`M${1356 + offset} ${319 - offset * .23} C${1328 + offset * 1.4} 383 ${1321 + offset * 1.65} 524 ${1314 + offset * 1.85} 734`}
            fill="none" stroke="white" strokeLinecap="round" strokeWidth={1.6 + i % 4}
            strokeDasharray={`${22 + i % 5 * 9} ${116 - i % 5 * 9}`}
            className="valley-jet" style={{ animationDuration: `${1.1 + i % 7 * .14}s`, animationDelay: `-${i * .31}s` }} />
        );
      })}
      {[0, 1, 2].map(i => (
        <image key={i} href={mist} x={1105 + i * 28} y="640" width="342" height="132"
          preserveAspectRatio="none" className="valley-spray" style={{ animationDelay: `-${i * 3}s` }} />
      ))}
      {[0, 1].map(i => (
        <ellipse key={i} cx="1305" cy="755" rx="85" ry="5" fill="none" stroke="white"
          className="valley-ring" style={{ animationDelay: `-${i * 3}s` }} />
      ))}
    </g>
  );
}

export function DefaultBackground({ style, cliff = false }: { style: CSSProperties; cliff?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [night, setNight] = useState(nightAmount);
  useEffect(() => {
    let timer: number | undefined;
    const update = () => setNight(nightAmount());
    const sync = () => {
      root.current?.classList.toggle('is-idle', document.hidden);
      window.clearInterval(timer);
      if (!document.hidden) {
        update();
        timer = window.setInterval(update, 30000);
      }
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);

  const shore = cliff ? 752 : 710;
  return (
    <div ref={root} className="ai00-default-bg" style={style} aria-hidden="true">
      <svg viewBox="0 0 1600 900" preserveAspectRatio="none">
        <image href={cliff ? waterfall : valley} width="1600" height="900" />
        <g opacity={night}>
          <image href={cliff ? waterfallNight : valleyNight} width="1600" height="900" />
          {stars.map(({ x, y, radius }, i) => (
            <circle key={i} cx={x} cy={y} r={radius} opacity={radius * .49} fill="white" />
          ))}
        </g>
        <g opacity={1 - night * .74}>
          <image href={mist} x="95" y="65" width="690" height="138" opacity=".25" className="valley-haze" />
          <image href={mist} x={cliff ? 230 : 105} y={cliff ? 481 : 432} width="670" height="134"
            opacity=".42" className="valley-haze valley-fog" />
          {cliff && <Cascade />}
          {(cliff ? ripples : riverRipples).map(({ x, depth, width, duration, delay }, i) => {
            const y = shore + depth * (900 - shore);
            return <path key={i} d={`M${x} ${y} q${width * .45} -1 ${width} 0`} stroke="white"
              strokeWidth={(cliff ? .7 : .95) + depth * 1.6} fill="none" strokeLinecap="round" className="valley-glint"
              style={{ animationDuration: `${cliff ? duration : duration * .88}s`, animationDelay: `${delay}s` }} />;
          })}
        </g>
      </svg>
    </div>
  );
}
