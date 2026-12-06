// Installed only in the private shell of a compiled React view. Transfer one
// bounded report at a time. The guest has no native message handler.
if (window === top) {
  let serial = 0, pending = false;
  const receive = (event) => {
    if (event.source !== document.querySelector('iframe')?.contentWindow) return;
    const { kind, value } = event.data || {};
    if (!['snapshot', 'error'].includes(kind) || typeof value !== 'string' ||
      new TextEncoder().encode(value).length > 65536) return;
    window.pagePreview = { kind, value };
    if (!pending) {
      pending = true;
      setTimeout(() => { pending = false; document.title = 'Page preview ' + ++serial; }, 80);
    }
  };
  addEventListener('message', receive);
}
