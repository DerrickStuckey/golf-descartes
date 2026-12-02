// Grand Tour persistence (per-viewer browser storage). Two keys, never any classic key:
// - 'golf-descartes-tour-v1-run': the resumable snapshot of a seeded (non-daily) run;
// - 'golf-descartes-tour-v1-daily-<date>': that day's Daily Tour run.
// Every access is wrapped in try/catch and every read is shape-validated (readDaily style):
// a bad or foreign value reads as null and never throws.

import { MAX_SHOTS } from "../types";
import type { Contact, FlightShot, Point, ShotStatus } from "../engine/types";
import { BAG_KEYS, isBag, isBagKey, type BagKey } from "./bag";
import { GUESS_MAX, type Notebook, type RunHole, type RunPhase, type RunState, type Stars } from "./run";
import { TOUR_HOLES, isTourSeed } from "./tour";

export const TOUR_RUN_KEY = "golf-descartes-tour-v1-run";
export const TOUR_DAILY_PREFIX = "golf-descartes-tour-v1-daily-";
/** Seeded tours whose Bag this browser has seen (the run ended); replays of them are unscored. */
export const TOUR_SEEN_KEY = "golf-descartes-tour-v1-seen";
export const SEEN_MAX = 64;

const STATUSES: readonly ShotStatus[] = ["ok", "in", "ob", "lost", "blocked", "water"];
const PHASES: readonly RunPhase[] = ["playing", "busted", "done", "abandoned"];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && !Number.isNaN(v);
/** Stored points may be non-finite (a "lost" shot): JSON writes those as null. */
const pointOf = (p: unknown): Point | null =>
  isObj(p) && (isNum(p.x) || p.x === null) && (isNum(p.y) || p.y === null)
    ? { x: p.x === null ? NaN : (p.x as number), y: p.y === null ? NaN : (p.y as number) }
    : null;

function strMap(v: unknown, max = 16): Record<string, string> {
  if (!isObj(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v).slice(0, max)) if (k.length <= 16 && typeof x === "string") out[k] = x.slice(0, GUESS_MAX);
  return out;
}

function shotOf(v: unknown): FlightShot | null {
  if (!isObj(v) || !isObj(v.settings) || !STATUSES.includes(v.status as ShotStatus)) return null;
  const landing = pointOf(v.landing);
  if (!landing) return null;
  const values: Record<string, number> = {};
  for (const [k, x] of Object.entries(isObj(v.settings.values) ? v.settings.values : {})) if (isNum(x)) values[k] = x;
  const fns = strMap(v.settings.fns) as FlightShot["settings"]["fns"];
  const shot: FlightShot = { settings: { values, fns }, landing, status: v.status as ShotStatus };
  if (Array.isArray(v.path) && v.path.length <= 200) {
    const path = v.path.map(pointOf);
    if (path.every((p): p is Point => !!p)) shot.path = path;
  }
  if (isObj(v.contact) && isNum(v.contact.t) && ["tree", "wall", "water"].includes(v.contact.kind as string)) {
    const at = pointOf(v.contact.at);
    if (at) shot.contact = { at, t: v.contact.t, kind: v.contact.kind as Contact["kind"] };
  }
  if (isNum(v.penalty) && v.penalty >= 0 && v.penalty <= 2) shot.penalty = v.penalty;
  return shot;
}

function starsOf(v: unknown): Stars | null {
  return Array.isArray(v) && v.length === 3 && v.every((b) => typeof b === "boolean") ? [v[0], v[1], v[2]] : null;
}

function holeOf(v: unknown): RunHole | null {
  if (!isObj(v) || !Array.isArray(v.shots) || !isNum(v.strokes) || typeof v.done !== "boolean") return null;
  const shots = v.shots.map(shotOf);
  if (shots.some((s) => !s) || shots.length > MAX_SHOTS) return null;
  const hole: RunHole = {
    shots: shots as FlightShot[],
    guesses: strMap(v.guesses),
    strokes: v.strokes,
    done: v.done,
    score: isNum(v.score) ? v.score : null,
    stars: starsOf(v.stars),
  };
  if (isObj(v.bagChecks)) {
    const checks: Partial<Record<BagKey, boolean>> = {};
    for (const [k, b] of Object.entries(v.bagChecks)) if (isBagKey(k) && typeof b === "boolean") checks[k] = b;
    hole.bagChecks = checks;
  }
  if (hole.done !== (hole.score !== null) || hole.done !== (hole.stars !== null)) return null;
  return hole;
}

/** Validate a parsed snapshot. Returns a clean RunState, or null if anything is off. */
export function parseRun(v: unknown): RunState | null {
  if (!isObj(v) || v.v !== 1 || !isTourSeed(v.seed) || typeof v.daily !== "boolean" || !isBag(v.bag)) return null;
  if (!Array.isArray(v.pars) || v.pars.length !== TOUR_HOLES || !v.pars.every((p) => Number.isInteger(p) && p > 0 && p < 20)) return null;
  if (!Array.isArray(v.holes) || v.holes.length !== TOUR_HOLES) return null;
  if (!Number.isInteger(v.idx) || (v.idx as number) < 0 || (v.idx as number) >= TOUR_HOLES) return null;
  if (!isNum(v.budget) || typeof v.scored !== "boolean" || !PHASES.includes(v.phase as RunPhase)) return null;
  const holes = v.holes.map(holeOf);
  if (holes.some((h) => !h)) return null;
  const notebook: Notebook = {};
  if (isObj(v.notebook)) {
    for (const k of BAG_KEYS) {
      const e = v.notebook[k];
      if (isObj(e) && typeof e.guess === "string" && typeof e.confirmed === "boolean") notebook[k] = { guess: e.guess.slice(0, GUESS_MAX), confirmed: e.confirmed };
    }
  }
  return {
    v: 1,
    seed: v.seed,
    daily: v.daily,
    bag: { ...v.bag },
    idx: v.idx as number,
    pars: v.pars as number[],
    holes: holes as RunHole[],
    notebook,
    budget: v.budget,
    scored: v.scored,
    phase: v.phase as RunPhase,
  };
}

/** Paths are display-only: store them at 4 decimals to keep the snapshot small. */
const r4 = (n: number) => (Number.isFinite(n) ? Math.round(n * 1e4) / 1e4 : n);
function compact(s: RunState): RunState {
  return {
    ...s,
    holes: s.holes.map((h) => ({
      ...h,
      shots: h.shots.map((x) => (x.path ? { ...x, path: x.path.map((p) => ({ x: r4(p.x), y: r4(p.y) })) } : x)),
    })),
  };
}

function readKey(key: string): RunState | null {
  try {
    return parseRun(JSON.parse(localStorage.getItem(key) || "null"));
  } catch {
    return null;
  }
}
function writeKey(key: string, s: RunState) {
  try {
    localStorage.setItem(key, JSON.stringify(compact(s)));
  } catch {
    /* ignore (private mode, quota) */
  }
}

/** The resumable seeded (non-daily) run, or null. */
export function readRun(): RunState | null {
  const s = readKey(TOUR_RUN_KEY);
  return s && !s.daily ? s : null;
}
export function clearRun() {
  try {
    localStorage.removeItem(TOUR_RUN_KEY);
  } catch {
    /* ignore */
  }
}

/** That date's Daily Tour run, or null. */
export function readDailyTour(date: string): RunState | null {
  const s = readKey(TOUR_DAILY_PREFIX + date);
  return s && s.daily && s.seed === date ? s : null;
}

/** Write that date's Daily Tour, pruning strictly older Daily Tour keys (never today's or newer). */
export function writeDailyTour(date: string, s: RunState) {
  writeKey(TOUR_DAILY_PREFIX + date, s);
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(TOUR_DAILY_PREFIX)) continue;
      const d = k.slice(TOUR_DAILY_PREFIX.length);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < date) localStorage.removeItem(k);
    }
  } catch {
    /* ignore */
  }
}

/** Write a run snapshot to its key (call after every action). */
export function saveRun(s: RunState) {
  if (s.daily) writeDailyTour(s.seed, s);
  else writeKey(TOUR_RUN_KEY, s);
}

function readSeen(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(TOUR_SEEN_KEY) || "[]");
    return Array.isArray(v) ? v.filter((x): x is string => isTourSeed(x)) : [];
  } catch {
    return [];
  }
}
/** Whether this browser has already seen this seeded tour's Bag (a run of it ended). */
export const bagSeen = (seed: string): boolean => readSeen().includes(seed);
/** Remember that a seeded tour's Bag was revealed (keeps the newest SEEN_MAX seeds). */
export function markBagSeen(seed: string) {
  if (!isTourSeed(seed)) return;
  const list = readSeen().filter((x) => x !== seed);
  list.push(seed);
  try {
    localStorage.setItem(TOUR_SEEN_KEY, JSON.stringify(list.slice(-SEEN_MAX)));
  } catch {
    /* ignore */
  }
}
