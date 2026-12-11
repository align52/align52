import { useState } from 'preact/hooks';
import type { WindowTheme } from '../../../core/proto/protocol.ts';
import { LOCAL_TARGET } from '../client.ts';
import { pageClient, pageLive } from './target-pages.ts';
import { setPref } from './form.tsx';
import { ansi, themes, windowTheme } from './theme.ts';
import './theme-tiles.css';

const surfaces = ['bg', 'pane', 'line', 'line2', 'fg', 'fg2', 'terminal-text'];
const lines: [number, string][][] = [
  [[14, 'ansi-yellow'], [46, 'terminal-text']], [[30, 'ansi-green'], [20, 'terminal-text']],
  [[24, 'ansi-red']], [[10, 'ansi-bright-black'], [38, 'terminal-text']],
  [[8, 'ansi-blue'], [26, 'ansi-cyan'], [12, 'ansi-magenta']], [[52, 'ansi-white']],
  [[5, 'ansi-magenta'], [4, 'terminal-text']],
];
const swatches = (roles: readonly string[], theme: WindowTheme, kind: string) =>
  <span aria-hidden="true" class={'theme-swatches ' + kind} data-theme={theme}>
    {roles.map(role => <i key={role} style={{ background: 'var(--' + role + ')' }} />)}
  </span>;

function Miniature({ theme }: { theme: WindowTheme }) {
  return <span aria-hidden="true" class="theme-mini" data-theme={theme}>
    <span class="theme-side"><i/><i/><i/><i/><i/></span>
    <span class="theme-tabs"><i/></span>
    <span class="theme-term">{lines.map((line, index) => <span key={index}>
      {line.map(([width, role]) => <i key={role} style={{ width: width + '%', background: 'var(--' + role + ')' }}/>)}
    </span>)}</span>
    <span class="theme-board"><span><i/><i/><i/><i/><i/></span></span>
  </span>;
}

export function ThemeTiles() {
  const selected = windowTheme();
  const [focused, focus] = useState<WindowTheme | null>(null);
  return <div class="theme-setting">
    <div class="theme-label" id="theme-label">Theme</div>
    <div class="theme-tiles" role="radiogroup" aria-labelledby="theme-label"
      onFocusOut={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) focus(null); }}
      onKeyDown={event => {
        const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]')];
        const at = radios.indexOf(document.activeElement as HTMLButtonElement);
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (at < 0 || !step) return;
        event.preventDefault();
        event.stopPropagation();
        radios[(at + step + radios.length) % radios.length]?.focus();
      }}>
      {themes.map(theme => <button type="button" class="theme-tile" key={theme} role="radio" aria-label={theme[0]!.toUpperCase() + theme.slice(1)} aria-checked={selected === theme}
        tabIndex={(focused ?? selected) === theme ? 0 : -1} disabled={!pageLive(LOCAL_TARGET)}
        onFocus={() => focus(theme)}
        onClick={() => {
          const peer = pageClient(LOCAL_TARGET);
          if (peer) setPref({ id: 'theme', patch: theme }, (name, args) => peer.call(name, args));
        }}
      ><Miniature theme={theme}/>{swatches(surfaces, theme, 'surfaces')}
          {swatches(ansi.map(colour => 'ansi-' + colour), theme, 'terminal')}
        <span>{theme[0]!.toUpperCase() + theme.slice(1)}</span>
      </button>)}
    </div>
  </div>;
}
