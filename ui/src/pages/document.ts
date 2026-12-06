// Parse a complete page without a browsing context, so authored html and body
// styles survive alongside its content. No guest node joins the workspace DOM.
export function pageDocument(markup: string) {
  const page = document.implementation.createHTMLDocument('');
  page.open();
  page.write(markup);
  page.close();
  return page;
}

// Frames have their own cascade. Give the root the workspace colours at zero
// specificity, before the page's styles. A short body paints its own box.
export function pageGround(doc: Document) {
  const tokens = getComputedStyle(document.documentElement);
  const style = doc.createElement('style');
  style.textContent = `:where(html){background-color:${tokens.getPropertyValue('--bg')};color:${tokens.getPropertyValue('--fg')}}`;
  return style;
}
