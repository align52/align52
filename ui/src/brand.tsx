// Align52's product mark (assets/brand/): the folded ribbon A.
// Size rules:
// - Below 40 px: flat (mark-16 optical form <= 20 px, mark-32 optical form 21..39 px).
// - 40..95 px: flat master, or tintcut (no blur) when `shaded` is requested.
// - >= 96 px: flat master, or warm/cool shaded with soft contact falloff when `shaded` is requested.
import { useId } from 'preact/hooks';

const P16_1 = 'M 2 14 L 4.9 4.7 Q 5.7 2 8.3 2 H 10 Q 9 2.4 8.5 4 L 6.1 11.2 Q 5.2 14 2 14 Z';
const P16_2 = 'M 10 2 Q 10.9 2 11.3 3.4 L 14 14 Q 11.1 14 10.3 11 L 10 10 Q 11.2 9.1 11.3 7.8 Q 10.7 9.3 9 10 L 7 11 Q 7.5 9.1 8.6 8.4 L 9.1 8.1 L 8.5 5.6 L 9.1 3.2 Q 9.4 2 10 2 Z';

const P32_1 = 'M 6 26 L 10 11 Q 11.5 6 15.9 6 H 18 Q 16.9 6.3 16.2 8.5 L 12.3 21.3 Q 10.8 26 6 26 Z';
const P32_2 = 'M 20.5 10.3 L 26 26 Q 20.8 26 19.3 21.4 L 18.6 19.4 Q 22.8 16.5 20.5 10.3 Z';
const P32_3 = 'M 18.3 6 Q 19.3 6 19.8 7.7 L 20.5 10.3 Q 22.6 17 16.9 19.4 L 13 21 Q 13.7 17.4 15.8 16.2 L 17.4 15.5 L 16.1 11.1 L 17.1 7.4 Q 17.5 6 18.3 6 Z';

const FLAT_R = 'M310.71 84L424 464C356 464 307.69 423.87 286.26 352L274.33 312C316 284 332 238 332 185C332 151 318.99 111.79 310.71 84Z';
const FLAT_L = 'M0 464L103.75 116C124.32 47 156 0 216 0L267 0C249 0 238.89 12.75 233.74 30L137.74 352C116.03 424.83 71 464 0 464Z';
const FLAT_F = 'M267 0C280 0 288.26 8.71 293.12 25L311.9 88C319.33 112.92 325 140 325 166C325 246 291.14 292.75 228 318L156 346.8C169.71 300.8 172 265 228 241.6L250.48 232L218.28 124L241 29C245 11 255 0 267 0Z';

const SHADED_R = FLAT_R + 'M264.88 298.43L270.07 291.34L275.13 287.15L279.94 282.76L284.5 278.17L288.8 273.37L292.52 268.78L295.72 264.45L299.04 259.51L301.86 254.85L305.02 249.06L307.92 243.03L310.56 236.76L312.75 230.81L314.89 224.07L316.62 217.68L318.25 210.46L319.51 203.61L320.63 195.89L321.42 188.57L321.98 181.03L322.3 173.27L322.4 165.42L322.24 158.45L321.83 151.44L321.12 143.81L320.14 136.16L318.83 127.93L317.27 119.73L315.35 110.99L311.2 94.93L303.94 70.42L303.87 61.08L346.36 203.58L342.92 198.34L308.98 84.51L312.57 83.97L320.21 109.48L324.76 125.98L328.41 141.27L331.15 155.56L332.25 163.01L333.09 170.43L333.62 177.77L333.8 184.4L333.66 193.5L333.19 202.52L332.38 211.38L331.3 219.45L329.91 227.36L328.2 235.11L326.15 242.67L323.76 250.05L321.02 257.22L318.16 263.66L314.99 269.91L311.49 275.96L307.34 282.29L302.78 288.36L297.82 294.17L292.44 299.7L286.65 304.95L280.42 309.9L274.33 312Z';
const SHADED_F = FLAT_F + 'M217.32 85.1L217.39 75.75L231.86 27.3L234.23 21.04L237.15 15.27L240.28 10.59L243.94 6.47L247.66 3.35L251.83 0.82L255.26 -0.65L257.7 -1.33L262.35 -0.97L267 0L264.61 1.05L262.52 2.38L260.38 3.1L258.3 4.1L256.29 5.38L254.36 6.93L252.16 9.15L250.1 11.76L248.2 14.74L246.49 18.08L244.73 22.42L243.28 27.21L230.07 82.46L226.92 87.87Z';

// Front, fold and rear in the geometry used by the large shaded mark.
export const ribbonFaces = [FLAT_L, SHADED_F, SHADED_R];

export function BrandMark({
  size = 16,
  shaded = false,
  class: className,
  label,
}: {
  size?: number;
  shaded?: boolean;
  class?: string;
  label?: string;
}) {
  const uid = useId().replace(/:/g, '');
  const a11y = label ? { role: 'img' as const, 'aria-label': label } : { 'aria-hidden': true };
  const cls = className ? `brand-a ${className}` : 'brand-a';

  // Optical small forms below 40 px (always flat).
  if (size <= 20) {
    return (
      <svg class={cls} viewBox="0 0 16 16" width={size} height={size} fill="currentColor" {...a11y}>
        <path d={P16_1} />
        <path d={P16_2} />
      </svg>
    );
  }
  if (size < 40) {
    return (
      <svg class={cls} viewBox="4 4 24 24" width={size} height={size} fill="currentColor" {...a11y}>
        <path d={P32_1} />
        <path d={P32_2} />
        <path d={P32_3} />
      </svg>
    );
  }

  const width = Math.round((size * 424) / 468);
  if (!shaded) {
    return (
      <svg class={cls} viewBox="0 -2 424 468" width={width} height={size} fill="currentColor" {...a11y}>
        <path d={FLAT_R} />
        <path d={FLAT_L} />
        <path d={FLAT_F} />
      </svg>
    );
  }

  // 40..95 px: warm/cool tintcut without blur.
  if (size < 96) {
    return (
      <svg class={cls} viewBox="0 -2 424 468" width={width} height={size} {...a11y}>
        <path d={SHADED_R} fill="#a9abb1" />
        <path d={SHADED_F} fill="#cbcbcd" />
        <path d={FLAT_L} fill="#f3f0e9" />
      </svg>
    );
  }

  // >= 96 px: full warm/cool shaded faces with soft contact falloff.
  return (
    <svg class={cls} viewBox="0 -2 424 468" width={width} height={size} {...a11y}>
      <defs>
        <RibbonShading uid={uid} />
        <clipPath id={`${uid}-legR`}><path d={SHADED_R} /></clipPath>
        <clipPath id={`${uid}-fold`}><path d={SHADED_F} /></clipPath>
      </defs>
      <path d={SHADED_R} fill={`url(#${uid}-t2)`} />
      <g clip-path={`url(#${uid}-legR)`} fill="#08090c">
        <path d={FLAT_F} opacity=".2" filter={`url(#${uid}-ao)`} />
        <path d={FLAT_F} opacity=".34" filter={`url(#${uid}-ct)`} transform="translate(3.5 5)" />
      </g>
      <path d={SHADED_F} fill={`url(#${uid}-t1)`} />
      <g clip-path={`url(#${uid}-fold)`} fill="#08090c">
        <path d={FLAT_L} opacity=".2" filter={`url(#${uid}-ao)`} />
        <path d={FLAT_L} opacity=".34" filter={`url(#${uid}-ct)`} transform="translate(3.5 5)" />
      </g>
      <path d={FLAT_L} fill={`url(#${uid}-t0)`} />
    </svg>
  );
}

// Shared by the large mark and the rest of the shaded wordmark, in the same 468-unit space.
export function RibbonShading({ uid }: { uid: string }) {
  return <>
    <linearGradient id={`${uid}-t0`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="150" y2="464">
      <stop offset="0" stop-color="#f6f3ec" /><stop offset="1" stop-color="#ece8e0" />
    </linearGradient>
    <linearGradient id={`${uid}-t1`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="150" y2="464">
      <stop offset="0" stop-color="#d3d3d4" /><stop offset="1" stop-color="#c0c1c5" />
    </linearGradient>
    <linearGradient id={`${uid}-t2`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="150" y2="464">
      <stop offset="0" stop-color="#b3b5ba" /><stop offset="1" stop-color="#9c9fa7" />
    </linearGradient>
    <filter id={`${uid}-ao`} x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="15" />
    </filter>
    <filter id={`${uid}-ct`} x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="4.5" />
    </filter>
  </>;
}
