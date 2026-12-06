import { I } from '../ui.tsx';
import type { ComponentChildren } from 'preact';
import { Key } from './key.tsx';
import { Name } from './name.tsx';

export function PreviewSplit({ children, pane }: { children: ComponentChildren; pane?: ComponentChildren }) {
  return (
    <div class="kit-preview-split" data-open={pane ? '' : undefined}>
      {children}
      {pane}
    </div>
  );
}

export function PreviewPane({
  address,
  children,
  reload,
  browse,
  close,
  copy,
}: {
  address: string;
  children: ComponentChildren;
  reload?: () => void;
  browse?: () => void;
  close: () => void;
  copy?: (address: string) => Promise<void>;
}) {
  return (
    <aside class="kit-preview-pane" aria-label="Dev server preview">
      <header>
        <Name name={address} copyLabel="Copy preview address" onCopy={copy} />
        <div>
          {reload && (
            <Key icon={<I n="reload"/>} onClick={reload}>
              Reload preview
            </Key>
          )}
          {browse && (
            <Key icon={<I n="external"/>} rank="quiet" onClick={browse}>
              Open in browser
            </Key>
          )}
          <Key rank="quiet" cap="esc" aria-label="Close preview" onClick={close}>
            Close preview
          </Key>
        </div>
      </header>
      {children}
    </aside>
  );
}
