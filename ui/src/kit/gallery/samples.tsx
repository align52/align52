// Example page areas for the gallery only: what an agent might show on a page, drawn plainly so a thumbnail reads.
// They are fixtures, not kit pieces; a real page is whatever its agent made.
import type { ComponentChildren } from 'preact';

const Page = ({ children }: { children: ComponentChildren }) => (
  <svg class="g-sample" viewBox="0 0 960 600" preserveAspectRatio="xMidYMin meet" aria-hidden="true">{children}</svg>
);

/** How the example project is built: three parts in a row and the store under the middle one. */
export const Built = () => (
  <Page>
    <path class="s-line" d="M290 250h80M590 250h80M480 310v90" />
    {[[70, 'Phone'], [370, 'Sync'], [670, 'Watch']].map(([x, word]) => (
      <g key={word}>
        <rect class="s-box" x={x} y="190" width="220" height="120" rx="18" />
        <text class="s-word" x={Number(x) + 110} y="262" text-anchor="middle">{word}</text>
      </g>
    ))}
    <rect class="s-box" x="370" y="400" width="220" height="96" rx="18" />
    <text class="s-word" x="480" y="460" text-anchor="middle">Sets</text>
  </Page>
);

/** A screen of the example app: a phone with a title, two figures and its one key. */
export const Screen = () => (
  <Page>
    <rect class="s-box" x="330" y="40" width="300" height="520" rx="44" />
    <rect class="s-ink" x="370" y="96" width="150" height="18" rx="9" />
    <rect class="s-dim" x="370" y="130" width="96" height="12" rx="6" />
    <text class="s-figure" x="370" y="290">8 × 50 m</text>
    <rect class="s-dim" x="370" y="322" width="200" height="12" rx="6" />
    <rect class="s-dim" x="370" y="346" width="140" height="12" rx="6" />
    <rect class="s-key" x="370" y="444" width="220" height="64" rx="32" />
    <text class="s-word" x="480" y="486" text-anchor="middle">Start set</text>
    <path class="s-line" d="M120 150h150M120 476h150M690 300h150" />
    <rect class="s-dim" x="120" y="166" width="110" height="12" rx="6" />
    <rect class="s-dim" x="120" y="492" width="130" height="12" rx="6" />
    <rect class="s-dim" x="690" y="316" width="120" height="12" rx="6" />
  </Page>
);

/** The states of one thing and how each follows the last. */
export const States = () => (
  <Page>
    <path class="s-line" d="M250 300h70M500 300h70M750 300h60" />
    <path class="s-line" d="M660 268c0-90-250-90-250 0" />
    {[[80, 'Ready'], [330, 'Swimming'], [580, 'Resting']].map(([x, word]) => (
      <g key={word}>
        <rect class="s-box" x={x} y="268" width="170" height="64" rx="32" />
        <text class="s-word" x={Number(x) + 85} y="310" text-anchor="middle">{word}</text>
      </g>
    ))}
    <rect class="s-key" x="812" y="268" width="100" height="64" rx="32" />
    <text class="s-word" x="862" y="310" text-anchor="middle">Done</text>
  </Page>
);

/** One piece that was taken, shown alone. */
export const Button = () => (
  <Page>
    <rect class="s-key" x="300" y="236" width="360" height="128" rx="64" />
    <text class="s-large" x="480" y="318" text-anchor="middle">Start set</text>
  </Page>
);

/** Three ways side by side, none taken yet. */
export const Ways = () => (
  <Page>
    {[[60, 'On the phone'], [350, 'In the cloud'], [640, 'Both, synced']].map(([x, word], i) => (
      <g key={word}>
        <rect class="s-box" x={x} y="90" width="260" height="420" rx="18" />
        <text class="s-word" x={Number(x) + 28} y="148">{word}</text>
        <rect class="s-well" x={Number(x) + 28} y="180" width="204" height="120" rx="10" />
        <path class="s-line" d={['M118 240h88', 'M408 262l44-44 44 44', 'M698 240h40m28 0h40'][i]} />
        <rect class="s-dim" x={Number(x) + 28} y="336" width="204" height="12" rx="6" />
        <rect class="s-dim" x={Number(x) + 28} y="364" width="160" height="12" rx="6" />
        <rect class="s-dim" x={Number(x) + 28} y="392" width="184" height="12" rx="6" />
        <rect class="s-dim" x={Number(x) + 28} y="448" width="96" height="12" rx="6" />
      </g>
    ))}
  </Page>
);
