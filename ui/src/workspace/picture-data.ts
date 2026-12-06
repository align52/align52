const htmlTags = new Set(
  'address article aside b blockquote br button caption code col colgroup dd details div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i img input label legend li main mark nav ol option p pre section select small span strong style sub summary sup table tbody td textarea tfoot th thead time tr u ul'.split(
    ' ',
  ),
);
const svgTags = new Set(
  'svg g rect circle ellipse path line polyline polygon text tspan defs linearGradient radialGradient stop clipPath'.split(' '),
);
const attrs = new Set(
  'id class style title alt role type value placeholder checked disabled selected open colspan rowspan width height viewBox preserveAspectRatio fill fill-opacity stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray opacity d x y x1 y1 x2 y2 cx cy r rx ry points transform offset stop-color stop-opacity font-size text-anchor'.split(
    ' ',
  ),
);
/** Import layout and CSS from an inert template. Build the frame from allowed
 * nodes so navigation, preloading, focus and embedded documents never enter it.
 * CSP also covers requests made by CSS. No sandbox exceptions are needed. */
export function sealedHTML(source: string) {
  const doc = document.implementation.createHTMLDocument('');
  const template = doc.createElement('template');
  template.innerHTML = source;
  const shell = doc.createElement('div');
  function copy(node: Node, into: Element) {
    if (node.nodeType === Node.TEXT_NODE) {
      into.append(doc.createTextNode(node.textContent ?? ''));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element,
      name = el.localName;
    if (name === 'a' || name === 'html' || name === 'body' || name === 'head') {
      el.childNodes.forEach((n) => copy(n, into));
      return;
    }
    const svg = el.namespaceURI === 'http://www.w3.org/2000/svg';
    if (!(svg ? svgTags : htmlTags).has(name)) return;
    const safe = svg ? doc.createElementNS(el.namespaceURI, name) : doc.createElement(name);
    for (const a of el.attributes) {
      if (
        attrs.has(a.name) ||
        a.name.startsWith('aria-') ||
        (name === 'img' && a.name === 'src' && /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(a.value))
      )
        safe.setAttribute(a.name, a.value);
    }
    if (name === 'style') {
      // Serializing a style element must never turn its text into markup.
      safe.textContent = (el.textContent ?? '').replace(/</g, '\\3c ');
    } else el.childNodes.forEach((n) => copy(n, safe));
    into.append(safe);
  }
  template.content.childNodes.forEach((n) => copy(n, shell));
  return (
    "<!doctype html><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'\"><style>:root{color-scheme:dark}body{font-family:system-ui}</style>" +
    shell.innerHTML
  );
}
