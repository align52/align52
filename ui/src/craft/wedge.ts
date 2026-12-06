// A work sign's wedge geometry: shared by the in-SVG form (Turning) and the HTML-composited
// form (TurningSign) so both cut every agent's mark on the exact same radial paths.
const EVEN = [22.5, 67.5, 112.5, 157.5, 202.5, 247.5, 292.5, 337.5];
const TURNS: Record<string, number[]> = {
  claude: [27, 62, 90, 115, 135, 160, 192, 220, 247, 277, 310, 348],
  codex: [15, 75, 135, 195, 255, 315],
  chatgpt: [15, 75, 135, 195, 255, 315],
  own: [0, 45, 90, 135, 180, 225, 270, 315],
};

/** The angles a product's mark parts at; eight even wedges for any other. */
export const turnOf = (product: string) => TURNS[product] ?? EVEN;

/** The wedge between two angles, from the centre of a 24 unit box out past its corners. */
export function wedgePath(from: number, to: number) {
  const r = 17, at = (deg: number) => {
    const a = (deg * Math.PI) / 180;
    return (12 + r * Math.sin(a)).toFixed(2) + ' ' + (12 - r * Math.cos(a)).toFixed(2);
  };
  const span = (to - from + 360) % 360 || 360;
  return 'M12 12L' + at(from) + 'A' + r + ' ' + r + ' 0 ' + (span > 180 ? 1 : 0) + ' 1 ' + at(to) + 'Z';
}
