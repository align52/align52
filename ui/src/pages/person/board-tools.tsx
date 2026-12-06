import { TOOLS, ToolRail, type Tool } from '../../kit/index.ts';
import './person.css';

/** Handle only board-local keys; terminal, editor, IME and canvas input keep their own shortcuts. */
export function personToolShortcut(e: KeyboardEvent): Tool | undefined {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  if (e.target instanceof Element && e.target.closest('input, textarea, [contenteditable], .scratch-paper, [role="textbox"]')) return;
  return TOOLS.find(t => t.cap === e.key.toUpperCase())?.id;
}

export function PersonRail({ tool, onTool }: { tool: Tool; onTool: (tool: Tool) => void }) {
  return <ToolRail tool={tool} onTool={onTool} />;
}
