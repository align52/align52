import '../../../../tokens.css';
import '../../../../parts.css';
import './gallery.css';
import { render } from 'preact';
import { paint, shell } from '../../../display.ts';
import { styleCodeStill } from '../frame.ts';
import { forms } from '../index.ts';
import { asInput, fixtures, type Fixture } from './fixtures.ts';

function Case({ fixture }: { fixture: Fixture }) {
  const { markup } = forms[fixture.form].render(asInput(fixture));
  return (
    <section class="forms-gallery-case">
      <h2>{fixture.label}</h2>
      <iframe title={fixture.label} sandbox="allow-same-origin" referrerPolicy="no-referrer" srcDoc={shell}
        onLoad={(event) => {
          const frame = event.currentTarget;
          const doc = frame.contentDocument;
          if (!doc?.body) return;
          paint(doc, styleCodeStill(markup), false, true);
          const article = doc.querySelector('.forms-code');
          if (article) {
            const fit = () => { frame.style.height = Math.ceil(article.getBoundingClientRect().height) + 'px'; };
            fit();
            new ResizeObserver(fit).observe(article);
          }
          frame.dataset.ready = 'true';
        }}
      />
    </section>
  );
}

const only = new URLSearchParams(location.search).get('only');
const visible = only ? fixtures.filter(({ form }) => form === only) : fixtures;
document.documentElement.dataset.effects = 'still';
render(<main class="forms-gallery">{visible.map((fixture) => <Case key={fixture.label} fixture={fixture} />)}</main>, document.body);
