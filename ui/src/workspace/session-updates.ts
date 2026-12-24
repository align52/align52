// Scoped invalidations for session controls. Unlike a general redraw, a
// machine update has one target and a finite set of interested views.
function channel() {
  const listeners = new Set<(id:string) => void>();
  return {
    listen(fn:(id:string) => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    publish(id:string) { for (const fn of listeners) fn(id); },
  };
}

export const inventoryChanges = channel();
export const connecting = channel();
export const connectionRequests = channel();
export const draftRoutes = channel();
