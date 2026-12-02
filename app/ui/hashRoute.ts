"use client";

// The shell's route lives in the URL fragment (one page, no new routes). The snapshot is a
// module value, updated on hashchange / popstate and by navigate(), so useSyncExternalStore
// re-renders only on real navigation. mirrorHash() rewrites the address bar without
// changing the route (e.g. the Tour mirroring its seed so a reload resumes it), so the
// screen being mirrored is never remounted by its own mirror.

let current: string | null = null;
const listeners = new Set<() => void>();
const read = () => {
  try {
    return window.location.hash;
  } catch {
    return "";
  }
};
const sync = () => {
  const h = read();
  if (h === current) return;
  current = h;
  listeners.forEach((cb) => cb());
};

export function subscribeHash(cb: () => void) {
  listeners.add(cb);
  if (listeners.size === 1) {
    window.addEventListener("hashchange", sync);
    window.addEventListener("popstate", sync);
  }
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("popstate", sync);
    }
  };
}

export const hashSnapshot = () => (current ??= read());
export const serverHash = () => "";

function write(hash: string, push: boolean) {
  try {
    const url = `${window.location.pathname}${window.location.search}${hash}`;
    if (push) window.history.pushState(null, "", url);
    else window.history.replaceState(null, "", url);
  } catch {
    /* ignore: the route still changes in memory */
  }
}

/** Go to a route (a new history entry unless `replace`). */
export function navigate(hash: string, { replace = false } = {}) {
  if (hash === current && hash === read()) return;
  write(hash, !replace);
  current = hash;
  listeners.forEach((cb) => cb());
}

/** Rewrite the address bar only: the route (and so the mounted screen) stays as it is. */
export function mirrorHash(hash: string) {
  if (hash !== read()) write(hash, false);
}

/** An absolute link to this page with the given fragment. */
export function linkTo(hash: string): string {
  try {
    return `${window.location.origin}${window.location.pathname}${hash}`;
  } catch {
    return hash;
  }
}
