// Parse a complete page without a browsing context, so authored html and body
// styles survive alongside its content. No guest node joins the workspace DOM.
export function pageDocument(markup: string) {
  const page = document.implementation.createHTMLDocument('');
  page.open();
  page.write(markup);
  page.close();
  return page;
}

// A still has its own cascade. Only the shipped page kit consumes the private
// variables. Authored root, body and component colours keep their precedence.
const kitRoles = {
  bg: 'bg', well: 'well', raised: 'raised', surface: 'pane', fill: 'fill',
  'fill-hover': 'fill-hover', line: 'line', line2: 'line2', fg: 'fg', fg2: 'fg2', fg3: 'writer-seen',
};

export function themedKit(css: string) {
  if (!css.startsWith('/* Align52 page kit:')) return css;
  return css.replace(/:root\s*\{[^}]*\}/, rule =>
    rule.replace(/--([\w-]+):\s*([^;]+);/g, (original, name: string, value: string) =>
      Object.hasOwn(kitRoles, name) ? `--${name}:var(--align52-kit-${name},${value});` : original));
}

function groundRules() {
  const tokens = getComputedStyle(document.documentElement);
  const read = (name: string) => tokens.getPropertyValue('--' + name).trim();
  const themed = document.documentElement.dataset.theme && document.documentElement.dataset.theme !== 'graphite';
  const kit = themed ? Object.entries(kitRoles).map(([name, role]) => `--align52-kit-${name}:${read(role)};`).join('') : '';
  return `:where(html){background-color:${read('bg')};color:${read('fg')};${kit}}`;
}

export function pageGround(doc: Document) {
  const style = doc.createElement('style');
  style.textContent = groundRules();
  return style;
}

// Only the workspace's script-disabled stills have a ground sheet installed by paint().
export function refreshStillGrounds() {
  const rules = groundRules();
  for (const frame of document.querySelectorAll<HTMLIFrameElement>('iframe[srcdoc][sandbox]')) {
    const doc = frame.contentDocument;
    const ground = doc?.head?.querySelector('style[data-page-ground]');
    if (doc && ground) {
      if (doc.documentElement.hasAttribute('data-theme')) doc.documentElement.dataset.theme = document.documentElement.dataset.theme;
      ground.textContent = rules;
    }
  }
}
