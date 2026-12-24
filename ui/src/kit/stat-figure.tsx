// Statistics figures. A large figure is dot-pixel lettering, five cells by seven and a descender, each cell a weave of
// dots that thins towards the foot; it rises out of noise when first drawn. Each place keeps its group as the digit changes.
// Small figures are always the exact reading, including during a change.
import { useLayoutEffect, useMemo, useRef } from 'preact/hooks';
import { reveal } from './stat-motion.ts';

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
  let noise = '';
  rows.forEach((row, y) =>
    [...row].forEach((c, x) => {
      const box = `M${x * cell} ${y * cell}h${cell}v${cell}h-${cell}z`;
      if (c === '#') {
        const key = SHADE[y]! + (hash(x, y + ch.charCodeAt(0)) % 3);
        lit[key] = (lit[key] ?? '') + box;
      } else if (y < 7 && hash(x + 3, y * 7 + ch.charCodeAt(0)) % 4 === 0) noise += box;
    }),
  );
  return { width, lit, noise };
}
/** The drawn width of a figure in pixels, so a figure beside it can scale with it. */
export function figureWidth(text: string, cell = 12) {
  const cells = [...text].filter((c) => GLYPHS[c]).reduce((n, ch) => n + GLYPHS[ch]![0]!.length + 1, 0);
  return Math.max(1, cells - 1) * cell;
}
/** Each decimal place owns its incoming glyph. Only its lit cells resolve, so even the
 *  first frame has the right shape. A fresh digit interrupts the previous reveal. */
function Place({ ch, cell, id, at }: { ch: string; cell: number; id: string; at: number }) {
  const shape = useMemo(() => glyph(ch, cell), [ch, cell]);
  const place = useRef<SVGGElement>(null);
  const last = useRef(ch);
  useLayoutEffect(() => {
    const changed = last.current !== ch;
    last.current = ch;
    if (changed && /[0-9]/.test(ch)) return reveal(place.current!, 'data-changed', 'st-cell');
  }, [ch]);
  return (
    <g key={ch} ref={place} transform={`translate(${at * cell} 0)`} data-glyph={ch}>
      {shape.noise && <path class="st-nz" d={shape.noise} fill={`url(#${id}F)`} />}
      {Object.entries(shape.lit).map(([k, d]) => (
        <path key={k} class={'st-px cell-' + k[1]} d={d} fill={`url(#${id}${k[0]})`} />
      ))}
    </g>
  );
}

/** A figure in dot-pixel lettering. `cell` is the side of one cell in pixels: twelve for the Total, eight beside it. */
export function PixelFigure({ text, cell = 12, label }: { text: string; cell?: number; label?: string }) {
  const id = useRef('pf' + ++made).current;
  const chars = [...text].filter((c) => GLYPHS[c]);
  let x = 0;
  const placed = chars.map((ch, i) => {
    const at = x;
    x += GLYPHS[ch]![0]!.length + 1;
    return { ch, at, key: chars.length - i };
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
      {placed.map(({ ch, at, key }) => <Place key={key} ch={ch} at={at} cell={cell} id={id} />)}
    </svg>
  );
}

export function Count({ text, class: cls = '' }: { text: string; class?: string }) {
  return <span class={'st-od ' + cls}><span class="st-od-t st-od-d">{text}</span></span>;
}
