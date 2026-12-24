import { Key as ActionKey } from './key.tsx';
// The person's three tools, in the manner of the board's tray: select, draw, write. Each key is its drawing; its small
// hint (name and key) stands beside the rail while the pointer or the keyboard is on the key, never under the pointer.
// And the idea bin's count, for a board's header line.
import type { ComponentChildren, JSX } from 'preact';
import { Mark } from './mark.tsx';
import { StateSign } from './state.tsx';

export type Tool = 'select' | 'draw' | 'write';
export const TOOLS: readonly { id: Tool; name: string; cap: string }[] = [
  { id: 'select', name: 'Select', cap: 'V' },
  { id: 'draw', name: 'Draw', cap: 'D' },
  { id: 'write', name: 'Write', cap: 'T' },
];

const drawings: Record<Tool, () => JSX.Element> = {
  select: () => <path d="M3.55 3.25l8.9 4.3-3.75 1.3-1.45 3.9z" />,
  draw: () => <path d="M2.5 12.25c1.6-4.6 3.3-5.6 4.4-3.1s2.6 1.9 6.6-5.4" />,
  write: () => <path d="M3.25 5.25v-1.5h9.5v1.5M8 3.75v8.5M6.25 12.25h3.5" />,
};

/** `hint` holds one tool's hint open for the gallery's photographs. */
export function ToolRail({ tool, onTool, hint }: { tool: Tool; onTool: (tool: Tool) => void; hint?: Tool }) {
  return (
    <div class="kit-rail" role="toolbar" aria-label="Tools" aria-orientation="vertical">
      {TOOLS.map((t) => (
        <ActionKey rank={tool === t.id ? "ordinary" : "quiet"} square key={t.id} type="button" aria-pressed={tool === t.id} aria-label={t.name} aria-keyshortcuts={t.cap} show={hint === t.id ? 'hover' : undefined} onClick={() => onTool(t.id)}>
          <svg viewBox="0 0 16 16" aria-hidden="true">{drawings[t.id]()}</svg>
          <span class="kit-rail-hint" aria-hidden="true"><strong>{t.name}</strong><kbd>{t.cap}</kbd></span>
        </ActionKey>
      ))}
    </div>
  );
}

/** How many pages and pieces rest in the idea bin. Its usual form is `line`: a quiet count with the idea bin's sign
 *  that stands in a board's header line beside the project's counts. `floating` is the second form, on a ground of
 *  its own, for a place over the board that has no header line. */
export function BinCount({
  count, children,
  arrived = 0,
  arrivedBy = [],
  active,
  form = 'line',
  onPress,
  show,
}: {
  count: number;
  children?: ComponentChildren;
  arrived?: number;
  arrivedBy?: readonly string[];
  active?: boolean;
  form?: 'line' | 'floating';
  onPress?: () => void;
  show?: 'hover' | 'pressed' | 'focus';
}) {
  const label = `Idea bin, ${count} ${count === 1 ? 'item' : 'items'}${arrived > 0 ? `, ${arrived} new` : ''}`;
  return (
    <ActionKey
      type="button"
      class="kit-bin"
      rank={form === 'line' ? 'quiet' : 'ordinary'}
      data-form={form}
      aria-label={label}
      aria-pressed={active}
      show={show}
      onClick={onPress}
    >
      <StateSign state="bin" />
      <span>Idea bin</span>
      <b>{children ?? count}</b>
      {arrived > 0 && (
        <span class="kit-bin-new">
          {arrivedBy.map((agent) => <Mark key={agent} maker={agent} size={12} />)}
          +{arrived}
        </span>
      )}
    </ActionKey>
  );
}
