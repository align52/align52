import '../../../../tokens.css';
import '../../../../parts.css';
import './gallery.css';
import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { nextFrame } from '../../../../frame.ts';
import { paint, shell } from '../../../display.ts';
import { enableTextStillScroll } from '../frame.ts';
import { forms, type Still } from '../index.ts';
import { checkAllowlistInDocument } from '../sanitize.ts';
import { fixtures, asInput, type Fixture } from './fixtures.ts';

function Case({ fixture }: { fixture: Fixture }) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const [still, setStill] = useState<Still>();
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let current = true;
    Promise.resolve(forms[fixture.form].render(asInput(fixture))).then((result) => {
      if (current) setStill(result);
    });
    return () => { current = false; };
  }, [fixture]);

  useEffect(() => {
    const frame = iframe.current;
    const doc = frame?.contentDocument;
    if (!frame || !doc?.body || !still || !loaded) return;
    const violations = checkAllowlistInDocument(doc, still.markup);
    if (violations.length) throw new Error(JSON.stringify(violations));
    paint(doc, still.markup, false);
    const article = doc.querySelector('article');
    if (!article) return;
    const fit = () => {
      enableTextStillScroll(doc);
      frame.style.height = Math.ceil(article.getBoundingClientRect().height) + 'px';
    };
    const sync = nextFrame(fit);
    const resize = new ResizeObserver(sync);
    fit();
    resize.observe(article);
    frame.dataset.ready = 'true';
    frame.dataset.result = still.error ? 'error' : 'ok';
    return () => { sync.cancel(); resize.disconnect(); };
  }, [loaded, still]);

  return (
    <section class="forms-text-case" data-expected={fixture.failure ? 'error' : 'ok'}>
      <h2>{fixture.label}</h2>
      <iframe ref={iframe} title={fixture.label} sandbox="allow-same-origin" referrerPolicy="no-referrer"
        srcDoc={shell} onLoad={() => setLoaded(true)} />
    </section>
  );
}

const only = new URLSearchParams(location.search).get('only');
const visible = only ? fixtures.filter(({ form }) => form === only) : fixtures;
render(<main class="forms-text-gallery">{visible.map((fixture) => <Case key={fixture.file} fixture={fixture} />)}</main>, document.body);
