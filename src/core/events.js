// Minimal synchronous event bus. See docs/ARCHITECTURE.md for the event catalogue.
export function createEvents() {
  const map = new Map();
  return {
    on(name, fn) {
      if (!map.has(name)) map.set(name, new Set());
      map.get(name).add(fn);
      return () => map.get(name)?.delete(fn);
    },
    off(name, fn) { map.get(name)?.delete(fn); },
    emit(name, payload) {
      const set = map.get(name);
      if (set) for (const fn of [...set]) {
        try { fn(payload); } catch (e) { console.error(`[events] handler for "${name}" threw`, e); }
      }
      const any = map.get('*');
      if (any) for (const fn of [...any]) fn(name, payload);
    },
    clear() { map.clear(); },
  };
}
