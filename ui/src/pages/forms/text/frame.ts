/** Enable native scrolling after painting a still produced by this package. */
export function enableTextStillScroll(doc: Document) {
  const scrollers = doc.querySelectorAll<HTMLElement>(
    '.ft-table-box, .ft-md-table-box, .ft-vector-box, .ft-code pre, .ft-source, .ft-math-row, .ft-math-row-single',
  );
  if (!scrollers.length) return;
  // These generated documents contain only still markup and have no navigation targets.
  // The host must leave paint()'s inert policy in place for author-supplied HTML/SVG.
  doc.body.inert = false;
  for (const box of scrollers) {
    if (box.scrollWidth > box.clientWidth) {
      box.tabIndex = 0;
      box.setAttribute('role', 'region');
      box.setAttribute('aria-label', 'Scrollable content');
    } else {
      box.removeAttribute('tabindex');
      box.removeAttribute('role');
      box.removeAttribute('aria-label');
    }
  }
}
