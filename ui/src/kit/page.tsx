// A page as it is shown: its header (maker's mark, title, name, state, maker and date on one line that wraps cleanly),
// the closed frame it opens in as a pane (the header, the page area, nothing else), and the thumbnail a tile shows,
// which is the same page area drawn small in the one proportion.
import type { ComponentChildren } from 'preact';
import { Mark } from './mark.tsx';
import { Name } from './name.tsx';
import { ChangedSign, StateSign, type PageState } from './state.tsx';

export interface PageFacts {
  title: string;
  /** The readable name, such as start-button. */
  name: string;
  state: PageState;
  /** The maker's product id (marks.ts) and the maker as the person reads it. */
  maker: string;
  by: string;
  /** The date as it is shown (“14 Nov”, “today 14:12”) and as a machine reads it. */
  date: string;
  dateTime?: string;
  changed?: boolean;
  fileCount?:number;
  actions?:ComponentChildren;
}

export function PageHeader({ title, name, state, maker, by, date, dateTime, changed, fileCount, actions, onCopy }: PageFacts & { onCopy?: (name: string) => void | Promise<void> }) {
  return (
    <header class="kit-head kit-pane-head">
      <span class="kit-maker-tile"><Mark maker={maker} size={14}/></span>
      <div class="kit-head-line">
        <div class="kit-head-names"><h1 class="kit-head-title" title={title}>{title}</h1><Name name={name} onCopy={onCopy}/></div>
        <div class="kit-head-facts"><StateSign state={state} word/>{changed && <ChangedSign count={fileCount}/>}
          <span>{by}</span><time dateTime={dateTime}>{date}</time></div>
      </div>
      {actions && <div class="kit-pane-actions">{actions}</div>}
    </header>
  );
}

/** The frame of an opened page: it fills the pane it stands in. */
export function PageFrame({ children, onCopy, ...facts }: PageFacts & { children: ComponentChildren; onCopy?: (name: string) => void | Promise<void> }) {
  return (
    <section class="kit-frame" aria-label={facts.title}>
      <PageHeader {...facts} onCopy={onCopy} />
      <div class="kit-frame-page">{children}</div>
    </section>
  );
}

/** The thumbnail: the page area at its nominal size (kit.css --kit-page-w by --kit-page-h), drawn at the tile's
 *  width. It takes no pointer and no keyboard. `src` shows a stored picture of the page in its place. */
export function Thumb({ children, src }: { children?: ComponentChildren; src?: string }) {
  return (
    <div class="kit-thumb" aria-hidden="true">
      {src ? <img src={src} alt="" draggable={false} /> : <div class="kit-thumb-page" inert>{children}</div>}
    </div>
  );
}
