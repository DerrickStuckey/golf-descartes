import { DAILY_SALT, LEVELS } from "./levels";
import { MAX_SHOTS, type Point, type Shot } from "./types";

/* ---------------- Best-score persistence (per-viewer convenience) ---------------- */

export const STORE_KEY = "golf-descartes-best";
export const bestListeners = new Set<() => void>();
export function subscribeBest(cb: () => void) {
  bestListeners.add(cb);
  return () => bestListeners.delete(cb);
}
export function readBestRaw(): string {
  try {
    return localStorage.getItem(STORE_KEY) || "{}";
  } catch {
    return "{}";
  }
}
export function parseBest(raw: string): Record<number, number> {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
export function saveBest(b: Record<number, number>) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(b));
  } catch {
    /* ignore */
  }
  bestListeners.forEach((cb) => cb());
}

/* ---------------- Flight Range bests (keyed by template name) ---------------- */

export const FLIGHT_BEST_KEY = "golf-descartes-flight-best-v1";
const flightBestListeners = new Set<() => void>();
export function subscribeFlightBest(cb: () => void) {
  flightBestListeners.add(cb);
  return () => flightBestListeners.delete(cb);
}
export function readFlightBestRaw(): string {
  try {
    return localStorage.getItem(FLIGHT_BEST_KEY) || "{}";
  } catch {
    return "{}";
  }
}
export function parseFlightBest(raw: string): Record<string, number> {
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object") return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, number] => typeof e[1] === "number"));
  } catch {
    return {};
  }
}
export function saveFlightBest(b: Record<string, number>) {
  try {
    localStorage.setItem(FLIGHT_BEST_KEY, JSON.stringify(b));
  } catch {
    /* ignore */
  }
  flightBestListeners.forEach((cb) => cb());
}

/* ---------------- Daily course persistence and sharing ---------------- */

export type Mode = "practice" | "daily" | "flight";
/** One finished (or in-progress, for daily) hole as the share grid needs it. */
export type HoleRecord = { shots: Shot[]; target: Point; score: number | null; detective?: boolean };
export type DailyHoleRecord = HoleRecord & { guesses: Record<string, string> };
export type DailyStore = { v: 1; holes: Record<number, DailyHoleRecord> };

export const DAILY_PREFIX = `golf-descartes-daily-${DAILY_SALT}-`;
/** Today's local date as YYYY-MM-DD. */
export function localDate(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function isPoint(p: unknown): p is Point {
  return !!p && typeof (p as Point).x === "number" && typeof (p as Point).y === "number";
}

export function readDaily(date: string): DailyStore {
  const empty: DailyStore = { v: 1, holes: {} };
  try {
    const raw = JSON.parse(localStorage.getItem(DAILY_PREFIX + date) || "null");
    if (!raw || raw.v !== 1 || typeof raw.holes !== "object" || !raw.holes) return empty;
    const holes: Record<number, DailyHoleRecord> = {};
    for (const [k, r] of Object.entries(raw.holes as Record<string, Partial<DailyHoleRecord>>)) {
      const i = Number(k);
      if (!(i >= 0 && i < LEVELS.length) || !r || !Array.isArray(r.shots) || !isPoint(r.target)) continue;
      holes[i] = {
        shots: r.shots.filter((s) => s && isPoint(s.landing) && s.settings).slice(0, MAX_SHOTS),
        target: r.target,
        score: typeof r.score === "number" ? r.score : null,
        detective: !!r.detective,
        guesses: r.guesses && typeof r.guesses === "object" ? r.guesses : {},
      };
    }
    return { v: 1, holes };
  } catch {
    return empty;
  }
}

export function writeDaily(date: string, store: DailyStore) {
  try {
    localStorage.setItem(DAILY_PREFIX + date, JSON.stringify(store));
    // Older days' courses are never needed again. Only prune strictly older dates: a tab
    // still pinned to yesterday must never delete today's progress written by another tab.
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith("golf-descartes-daily-") || k === DAILY_PREFIX + date) continue;
      const m = /(\d{4}-\d{2}-\d{2})$/.exec(k);
      // Other salts / malformed keys are stale formats; dated keys go only if older.
      if (!k.startsWith(DAILY_PREFIX) || !m || m[1] < date) localStorage.removeItem(k);
    }
  } catch {
    /* ignore */
  }
}

/** Merge a patch into one hole of a day's stored course and return the new store. */
export function patchDaily(date: string, i: number, patch: Partial<DailyHoleRecord> & { target: Point }): DailyStore {
  const store = readDaily(date);
  const prev = store.holes[i] ?? { shots: [], score: null, guesses: {} };
  const next: DailyStore = { v: 1, holes: { ...store.holes, [i]: { ...prev, ...patch } } };
  writeDaily(date, next);
  return next;
}

export const MODE_KEY = "golf-descartes-mode";
export function readMode(): Mode {
  try {
    const m = localStorage.getItem(MODE_KEY);
    return m === "daily" || m === "flight" ? m : "practice";
  } catch {
    return "practice";
  }
}
export function saveMode(m: Mode) {
  try {
    localStorage.setItem(MODE_KEY, m);
  } catch {
    /* ignore */
  }
}

/** Where a daily round opens: the first unfinished hole of that day's course. */
export function firstOpenDaily(store: DailyStore) {
  const first = LEVELS.findIndex((_, i) => store.holes[i]?.score == null);
  return first === -1 ? 0 : first;
}

export function flushDailyGuesses(p: { today: string; idx: number; target: Point; guesses: Record<string, string> } | null) {
  if (!p) return;
  const rec = readDaily(p.today).holes[p.idx];
  if (!rec && Object.values(p.guesses).every((g) => !g)) return;
  if (rec && JSON.stringify(rec.guesses) === JSON.stringify(p.guesses)) return;
  patchDaily(p.today, p.idx, { target: p.target, guesses: p.guesses });
}
