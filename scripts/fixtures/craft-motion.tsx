// Exercise the published parts directly, including unmounting a pending read.
import { render } from 'preact';
import { Failed, Loading, NeedsYou, Refused } from '../../ui/src/signs';
import { Turning, turnOf } from '../../ui/src/craft/sign.tsx';
import { MARKS } from '../../ui/src/marks.ts';
import '../../ui/src/tokens.css';
import '../../ui/src/parts.css';
import '../../ui/src/workspace/board.css';

function sample(name: string) {
  if (name === 'transfer')
    return (
      <Loading
        local
        label="Download"
        transfer={{
          have: 50,
          total: 100,
          stop: () => document.querySelector('main')!.setAttribute('data-stopped', 'true'),
        }}
      />
    );
  if (name === 'working')
    return (
      <span>
        <svg class="amark craft-sign" data-sign="working" width="22" height="22" viewBox="4 4 16 16" fill="currentColor" aria-hidden="true">
          <Turning bounds={turnOf('claude')} draw={() => <path d={MARKS.claude} transform="translate(5.5 5.5) scale(.542)" />} />
        </svg>{' '}
        Claude Code is working
      </span>
    );
  if (name === 'loading' || name === 'loading-spin')
    return <Loading label="Reading Cuegrid" local={name === 'loading-spin'} />;
  if (name === 'refused')
    return (
      <>
        <input data-refused="true" aria-label="Part name" placeholder="Part name" value="" />
        <Refused>Enter the part’s name.</Refused>
      </>
    );
  if (name === 'failed')
    return (
      <Failed>
        The drawing could not be read. <button>Read again</button>
      </Failed>
    );
  if (name === 'needs-you')
    return (
      <button>
        <NeedsYou /> Answer
      </button>
    );
  return null;
}
declare global {
  interface Window {
    craft(name: string): void;
  }
}
Object.assign(window, {
  craft(name: string) {
    render(null, document.querySelector('main')!);
    render(sample(name), document.querySelector('main')!);
  },
});
