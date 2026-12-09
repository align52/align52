// A native child WebView (host/src/live_page.rs) sits above the parent WebView's entire DOM,
// including top-layer <dialog> modals, sheets, and picker popovers. Hide the child surface
// whenever one of those overlays is open in its owning document, and reveal it when dismissed.

const OVERLAY_WITH_POPOVER = 'dialog[open], [role=dialog], .popup-layer .sheet, [data-picker]:popover-open';
const OVERLAY_FALLBACK = 'dialog[open], [role=dialog], .popup-layer .sheet';

export function liveSurfaceObscured(root: Pick<ParentNode, 'querySelector'>): boolean {
  try {
    return Boolean(root.querySelector(OVERLAY_WITH_POPOVER));
  } catch {
    return Boolean(root.querySelector(OVERLAY_FALLBACK));
  }
}

export function watchLiveSurfaceVisibility(doc: Document, onChange: (visible: boolean) => void): () => void {
  let visible = !liveSurfaceObscured(doc);
  const sync = () => {
    const next = !liveSurfaceObscured(doc);
    if (next === visible) return;
    visible = next;
    onChange(visible);
  };
  const onBeforeToggle = () => queueMicrotask(sync);
  const root = doc.documentElement ?? doc.body;
  const observer = typeof MutationObserver === 'function' && root ? new MutationObserver(sync) : null;
  observer?.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'role'] });
  doc.addEventListener('beforetoggle', onBeforeToggle, true);
  doc.addEventListener('toggle', sync, true);
  return () => {
    observer?.disconnect();
    doc.removeEventListener('beforetoggle', onBeforeToggle, true);
    doc.removeEventListener('toggle', sync, true);
  };
}
