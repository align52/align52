// Statistics figures. A large figure is dot-pixel lettering, five cells by seven and a descender, each cell a weave of
// dots that thins towards the foot; it rises out of noise when it is first drawn, and a digit that changes rises again.
// A small figure is an odometer: its digits roll into place, and roll on to a new value as it arrives.
import { useRef } from 'preact/hooks';

const GLYPHS: Record<string, string[]> = {
  '0': [' ### ', '#   #', '#   #', '#   #', '#   #', '#   #', ' ### '],
  '1': ['  #  ', ' ##  ', '  #  ', '  #  ', '  #  ', '  #  ', ' ### '],
  '2': [' ### ', '#   #', '    #', '   # ', '  #  ', ' #   ', '#####'],
  '3': ['#####', '   # ', '  #  ', '   # ', '    #', '#   #', ' ### '],
  '4': ['   # ', '  ## ', ' # # ', '#  # ', '#####', '   # ', '   # '],
  '5': ['#####', '#    ', '#### ', '    #', '    #', '#   #', ' ### '],
  '6': ['  ## ', ' #   ', '#    ', '#### ', '#   #', '#   #', ' ### '],
  '7': ['#####', '    #', '   # ', '  #  ', ' #   ', ' #   ', ' #   '],
  '8': [' ### ', '#   #', '#   #', ' ### ', '#   #', '#   #', ' ### '],
  '9': [' ### ', '#   #', '#   #', ' ####', '    #', '   # ', ' ##  '],
  '$': ['  #  ', ' ####', '# #  ', ' ### ', '  # #', '#### ', '  #  '],
  ',': ['  ', '  ', '  ', '  ', '  ', ' #', ' #', '# '],
  '.': [' ', ' ', ' ', ' ', ' ', ' ', '#'],
};
/** The weave of a cell's row: full dots down to the fifth row, then thinner. */
const SHADE = ['F', 'F', 'F', 'F', 'F', 'S', 'H', 'H'] as const;
const hash = (x: number, y: number) => (((x * 73856093) ^ (y * 19349663)) >>> 0) % 997;
let made = 0;

function glyph(ch: string, cell: number) {
  const rows = GLYPHS[ch] ?? [];
  const width = rows[0]?.length ?? 0;
  const lit: Record<string, string> = {};
  const noise: string[] = ['', ''];
  rows.forEach((row, y) =>
    [...row].forEach((c, x) => {
      const box = `M${x * cell} ${y * cell}h${cell}v${cell}h-${cell}z`;
      if (c === '#') {
        const key = SHADE[y]! + (hash(x, y + ch.charCodeAt(0)) % 3);
        lit[key] = (lit[key] ?? '') + box;
      } else if (y < 7 && hash(x + 3, y * 7 + ch.charCodeAt(0)) % 4 === 0) noise[hash(x, y) % 2] += box;
    }),
  );
  return { width, lit, noise };
}
/** The drawn width of a figure in pixels, so a figure beside it can scale with it. */
export function figureWidth(text: string, cell = 12) {
  const cells = [...text].filter((c) => GLYPHS[c]).reduce((n, ch) => n + glyph(ch, 1).width + 1, 0);
  return Math.max(1, cells - 1) * cell;
}
/** A figure in dot-pixel lettering. `cell` is the side of one cell in pixels: twelve for the Total, eight beside it. */
export function PixelFigure({ text, cell = 12, label }: { text: string; cell?: number; label?: string }) {
  const id = useRef('pf' + ++made).current;
  const chars = [...text].filter((c) => GLYPHS[c]);
  let x = 0;
  const placed = chars.map((ch, i) => {
    const g = glyph(ch, cell), at = x;
    x += g.width + 1;
    return { ch, g, at, key: chars.length - i + ':' + ch, i };
  });
  const width = Math.max(1, x - 1) * cell, height = 8 * cell;
  return (
    <svg class="st-pix" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label ?? text}>
      <defs>
        <pattern id={id + 'F'} width="4" height="4" patternUnits="userSpaceOnUse"><rect width="3" height="3" /></pattern>
        <pattern id={id + 'S'} width="8" height="8" patternUnits="userSpaceOnUse">
          <rect width="3" height="3" /><rect x="4" width="3" height="3" /><rect x="4" y="4" width="3" height="3" />
          <rect y="4" width="3" height="3" opacity=".35" />
        </pattern>
        <pattern id={id + 'H'} width="8" height="8" patternUnits="userSpaceOnUse">
          <rect width="3" height="3" /><rect x="4" y="4" width="3" height="3" /><rect x="4" width="3" height="3" opacity=".3" />
        </pattern>
      </defs>
      {placed.map(({ g, at, key, i }) => (
        <g key={key} transform={`translate(${at * cell} 0)`} style={{ '--g': i }}>
          {g.noise.map((d, k) => d && <path key={'n' + k} class="st-nz" d={d} fill={`url(#${id}F)`} style={{ '--d': k * 110 + 'ms' }} />)}
          {Object.entries(g.lit).map(([k, d]) => (
            <path key={k} class="st-px" d={d} fill={`url(#${id}${k[0]})`} style={{ '--d': Number(k[1]) * 120 + 40 + 'ms' }} />
          ))}
        </g>
      ))}
    </svg>
  );
}

/** A figure whose digits roll. The words are the element's text for reading and copying; the drawn digits are not. */
export function Count({ text, class: cls = '' }: { text: string; class?: string }) {
  const chars = [...text];
  return (
    <span class={'st-od ' + cls}>
      <span class="st-od-t">{text}</span>
      <span class="st-od-d" aria-hidden="true">
        {chars.map((c, i) => {
          const k = chars.length - i;
          return /\d/.test(c) ? (
            <i key={'d' + k} style={{ '--v': c, '--k': i }}><b /></i>
          ) : (
            <i key={'s' + k + c} class="st-od-s" data-c={c} />
          );
        })}
      </span>
    </span>
  );
}
