import {
  num, add, sub, mul, div, pow, sin, cos, neg, call,
  evaluate, evaluateDefs, varsOf, type Expr, type Env, type FnEnv, type FnName,
} from "./expr";
import type { HazardRule, PinRule } from "./engine/generate";

export type Slider = {
  kind: "slider";
  name: string;
  min: number;
  max: number;
  step: number;
  /** Range the hidden solution is drawn from (defaults to the slider range, inset slightly). */
  solve?: [number, number];
  /** Starting value (defaults to 0, clamped into range). */
  init?: number;
};

/** A control that picks which function a named call (e.g. f) uses. */
export type FnChoice = {
  kind: "fn";
  name: string;
  options: FnName[];
};

export type Control = Slider | FnChoice;

export type Level = {
  name: string;
  par: number;
  /**
   * Exactly two controls, one per target coordinate. Each level is built so that,
   * over the control ranges, exactly one setting of these lands dead center.
   */
  free: [Control, Control];
  /** Hidden constants, re-rolled from these choices every time the hole is played. */
  fixed: Record<string, number[]>;
  /** Intermediate variables, evaluated in order before x and y. */
  defs: { name: string; expr: Expr }[];
  x: Expr;
  y: Expr;
  radius: number;
  /** Optional extra constraint on a generated solution (e.g. keep away from a degenerate point). */
  accept?: (env: Env, x: number, y: number) => boolean;
  /** Hide exactly these constants, labelled ?₁, ?₂, … in this order (default: one per equation). */
  hide?: string[];
  /** Flight hole: x and y are a curve in t ∈ [0, 1] (injected as env.t) and the ball lands at t = 1. */
  flight?: true;
  /** Flight holes: hazards placed around the solution's path (see engine/generate placeHazards). */
  hazards?: HazardRule[];
  /** Flight holes: a moving pin (boss holes). */
  pin?: PinRule;
  /** Tour: maps a local constant to a Bag key, so the run's Bag value is pinned instead of rolled. */
  bag?: Record<string, string>;
  /** The out-of-range twin of a setting that would land in the same place (drawn as a mirror flag). */
  mirror?: (s: Settings, fixed: Env) => Settings | null;
  tier?: 1 | 2 | 3;
  course?: string;
  /** One-line lesson shown on the hole's card. */
  lesson?: string;
};

const s = (
  name: string, min: number, max: number, step = 0.1, solve?: [number, number], init?: number,
): Slider => ({ kind: "slider", name, min, max, step, solve, init });
const fnChoice = (name: string, options: FnName[]): FnChoice => ({ kind: "fn", name, options });

export const sliders = (level: Level) => level.free.filter((c): c is Slider => c.kind === "slider");
export const fnChoices = (level: Level) => level.free.filter((c): c is FnChoice => c.kind === "fn");

export const PLANE = 10; // plane spans [-PLANE, PLANE] on both axes

export const LEVELS: Level[] = [
  {
    name: "Tee Off",
    par: 2,
    free: [s("a", -8, 8), s("b", -8, 8)],
    fixed: { k: [-3, -2, -1, 1, 2, 3], m: [-2, -1.5, -0.5, 0.5, 1.5, 2] },
    defs: [],
    x: add("a", "k"),
    y: mul("m", "b"),
    radius: 0.9,
  },
  {
    name: "Shared Slider",
    par: 3,
    free: [s("a", -5, 5), s("b", -6, 6)],
    fixed: { k: [-2.5, -2, -1.5, 1.5, 2, 2.5], m: [-1.5, -1, 1, 1.5, 2] },
    defs: [],
    x: mul("k", "a"),
    y: add("a", mul("m", "b")),
    radius: 0.8,
  },
  {
    name: "Downhill",
    par: 3,
    // Both outputs are parabolas, so each slider has a mirror image that lands in the
    // same place. a only goes forward (a and -a give the same x). For y = 7 - (b + ?)²,
    // b runs 0 to 7 and the pin is only placed where b's mirror, -2? - b, falls
    // outside that range, so exactly one setting is perfect.
    free: [s("a", 0, 4, 0.1, [0.3, 3.5]), s("b", 0, 7)],
    fixed: { k: [-6, -5, -4, -3, -2, -1, 1, 2], m: [-2, -1, 1, 2, 3] },
    defs: [],
    x: add(pow("a", 2), "k"),
    y: sub(7, pow(add("b", "m"), 2)),
    radius: 0.8,
    accept: (env) => {
      const mirror = -2 * env.m - env.b;
      return mirror < -0.6 || mirror > 7.6;
    },
  },
  {
    name: "Dogleg",
    par: 4,
    free: [s("a", 0, 4, 0.1, [0.5, 3.5]), s("b", -8, 8)],
    fixed: { p: [1.5, 2, 2.5, 3], k: [0.5, 1.5, 2, 2.5] },
    defs: [],
    x: sub(pow("a", "p"), "b"),
    y: add("b", mul("k", "a")),
    radius: 0.75,
  },
  {
    name: "Inflection Point",
    par: 5,
    // Three hidden constants against two numbers per shot, and the first shot only
    // pins down ?1, so working out y's ?2 and ?3 takes at least two shots, and
    // usually three: subtracting two shots cancels ?2 but leaves a quadratic in ?3,
    // whose two roots mirror each other around the midpoint of the two b values.
    // The trick: the curve is point-symmetric about its inflection (?3, ?2), so
    // y(?3 + d) + y(?3 - d) = 2·?2. The cube is divided by 8 so test shots near
    // b = 0 stay on the grid (unscaled, ~40% of them flew out of bounds), and since
    // (b - ?3)³/8 = ((b - ?3)/2)³, whole-number test shots still give recognisable
    // values: 1/8, 1, 27/8, 8.
    free: [s("a", -8, 8), s("b", -6, 6)],
    fixed: { c: [-3, -2, -1, 1, 2, 3], k: [-4, -3, -2, -1, 1, 2, 3, 4], h: [-3, -2, -1, 1, 2, 3] },
    hide: ["c", "k", "h"],
    defs: [],
    x: add("a", "c"),
    y: add("k", div(pow(sub("b", "h"), 3), 8)),
    radius: 0.65,
    // Keep the pin off the flat stretch around the inflection (where a wide range of b
    // would sink it without any solving) and off the steep ends (where only one
    // slider notch could reach it).
    accept: (env) => {
      const d = Math.abs(env.b - env.h);
      return d ** 3 / 8 >= 1.2 && (3 * d ** 2) / 8 <= 10;
    },
  },
  {
    name: "Around the Bend",
    par: 4,
    // a is the angle in units of π, so -1 to 1 is one full turn (a = ±1 point the same
    // way, so pins keep away from that seam). b is the distance.
    free: [s("a", -1, 1, 0.025, [-0.85, 0.85]), s("b", 0, 8, 0.1, [2, 6])],
    fixed: { h: [-3, -2, -1, 1, 2, 3], k: [-3, -2, -1, 1, 2, 3] },
    defs: [],
    x: add(mul("b", cos(mul("a", "π"))), "h"),
    y: add(mul("b", sin(mul("a", "π"))), "k"),
    radius: 0.7,
  },
  {
    name: "Reciprocal",
    par: 5,
    free: [s("a", -5, 5, 0.1, undefined, 1), s("b", -6, 6)],
    fixed: { k: [-6, -5, -4, -3, 3, 4, 5, 6], m: [-3, -2, -1, 1, 2, 3] },
    defs: [],
    x: div("k", "a"),
    y: div(1, add("m", "b")),
    radius: 0.7,
    // Keep the pin off the asymptotes (where a 0.1 nudge flings the ball) and out of
    // the band near y = 0, which settings on both sides of b = -m would reach.
    accept: (env, _x, y) => Math.abs(env.a) >= 0.6 && Math.abs(y) >= 1.2 && Math.abs(y) <= 4,
  },
  {
    name: "Tilted Green",
    par: 5,
    // a and b still push the ball in straight lines, just along axes rotated by a
    // hidden angle t (radians). Kept clear of 0, ±π/2 and ±π, where the tilt would
    // be nothing, or just a swap or flip of the axes.
    free: [s("a", -9, 9), s("b", -9, 9)],
    fixed: { t: [-2.6, -2.2, -1.1, -0.7, -0.4, 0.4, 0.7, 1.1, 2.2, 2.6] },
    defs: [],
    x: sub(mul("a", cos("t")), mul("b", sin("t"))),
    y: add(mul("a", sin("t")), mul("b", cos("t"))),
    radius: 0.65,
  },
  {
    name: "Club Selection",
    par: 5,
    free: [s("a", -4, 4, 0.05, [-3, 3]), fnChoice("f", ["sin", "cos", "exp", "abs"])],
    fixed: { h: [-3, -2, -1, 1, 2, 3], k: [-3, -2, 2, 3] },
    defs: [],
    x: add("a", "h"),
    y: add(mul(3, call("f", "a")), "k"),
    radius: 0.6,
  },
];

/* ---------------- Generating a concrete hole ---------------- */

type Hiding = { mask?: Record<string, string>; reveal?: Record<string, string> };

/**
 * Replace fixed variables with numbers, tidying `+ -3` into `- 3` and vice versa.
 * Masked constants render as their label and are never tidied, so their sign stays secret.
 */
export function substitute(e: Expr, fixed: Env, hiding: Hiding = {}): Expr {
  switch (e.kind) {
    case "num":
      return e;
    case "var": {
      if (!(e.name in fixed)) return e;
      const value = fixed[e.name];
      const mask = hiding.mask?.[e.name];
      if (mask) return { kind: "num", value, mask };
      const reveal = hiding.reveal?.[e.name];
      return reveal ? { kind: "num", value, reveal } : num(value);
    }
    case "neg":
      return neg(substitute(e.arg, fixed, hiding));
    case "fn":
    case "call":
      return { ...e, arg: substitute(e.arg, fixed, hiding) };
    case "bin": {
      const left = substitute(e.left, fixed, hiding);
      const right = substitute(e.right, fixed, hiding);
      if ((e.op === "+" || e.op === "-") && right.kind === "num" && !right.mask && right.value < 0) {
        return { kind: "bin", op: e.op === "+" ? "-" : "+", left, right: { ...right, value: -right.value } };
      }
      return { ...e, left, right };
    }
  }
}

export type Settings = { values: Env; fns: FnEnv };

type Formulas = { defs: { name: string; expr: Expr }[]; x: Expr; y: Expr };

export type Hole = Formulas & {
  level: Level;
  fixed: Env;
  solution: Settings;
  /** The same formulas with one hidden constant per equation shown as "?". */
  masked: Formulas;
  hidden: { name: string; label: string; value: number }[];
  target: { x: number; y: number };
};

/** Pick one fixed constant per equation to hide (a constant shared between equations covers both). */
function chooseHidden(level: Level, fixed: Env, rng: () => number) {
  const hidden: string[] = level.hide ? [...level.hide] : [];
  for (const eq of level.hide ? [] : [...level.defs.map((d) => d.expr), level.x, level.y]) {
    const names = [...varsOf(eq)].filter((n) => n in fixed);
    if (names.length === 0 || names.some((n) => hidden.includes(n))) continue;
    hidden.push(choose(names, rng));
  }
  const subs = "₁₂₃₄₅₆₇₈₉";
  return hidden.map((name, i) => ({ name, label: hidden.length === 1 ? "?" : `?${subs[i]}`, value: fixed[name] }));
}

function formulas(level: Level, fixed: Env, hiding: Hiding): Formulas {
  return {
    defs: level.defs.map((d) => ({ name: d.name, expr: substitute(d.expr, fixed, hiding) })),
    x: substitute(level.x, fixed, hiding),
    y: substitute(level.y, fixed, hiding),
  };
}

export const roundTo = (x: number, step: number) => {
  const r = Math.round(x / step) * step;
  return Math.round(r * 1000) / 1000;
};

/**
 * Move a slider value by `k` steps, clamped to its range and snapped onto the same
 * min + i*step grid (rounded to 1/1000) that hole generation checks for uniqueness.
 */
export function nudge(s: Slider, v: number, k: number): number {
  const n = Math.round((s.max - s.min) / s.step);
  const i = Math.min(n, Math.max(0, Math.round((v - s.min) / s.step) + k));
  return Math.round((s.min + i * s.step) * 1000) / 1000;
}
const choose = <T,>(xs: T[], rng: () => number) => xs[Math.floor(rng() * xs.length)];

function shotFor(level: Level, fixed: Env, { values, fns }: Settings) {
  const env = evaluateDefs(level.defs, { ...fixed, ...values }, fns);
  return { x: evaluate(level.x, env, fns), y: evaluate(level.y, env, fns), env };
}

/**
 * Levels with a function choice are checked by brute force: no other club, and no
 * far-off slider setting with the same club, may land near the hole.
 */
function isUnique(level: Level, fixed: Env, sol: Settings, target: { x: number; y: number }) {
  const sls = sliders(level);
  const choices = fnChoices(level);
  if (choices.length === 0) return true;
  const fnCombos: FnEnv[] = choices.reduce<FnEnv[]>(
    (acc, c) => acc.flatMap((f) => c.options.map((o) => ({ ...f, [c.name]: o }))),
    [{}],
  );
  const grids = sls.map((sl) => {
    const n = Math.round((sl.max - sl.min) / sl.step);
    return Array.from({ length: n + 1 }, (_, i) => sl.min + i * sl.step);
  });
  const valueCombos: Env[] = sls.reduce<Env[]>(
    (acc, sl, i) => acc.flatMap((e) => grids[i].map((g) => ({ ...e, [sl.name]: g }))),
    [{}],
  );
  const near = level.radius * 1.6;
  for (const fns of fnCombos) {
    const sameClub = choices.every((c) => fns[c.name] === sol.fns[c.name]);
    for (const values of valueCombos) {
      const far = sls.some((sl) => Math.abs(values[sl.name] - sol.values[sl.name]) > (sl.max - sl.min) * 0.06);
      if (sameClub && !far) continue;
      const p = shotFor(level, fixed, { values, fns });
      if (Math.hypot(p.x - target.x, p.y - target.y) < near) return false;
    }
  }
  return true;
}

export function generateHole(level: Level, rng: () => number = Math.random): Hole {
  for (let attempt = 0; attempt < 500; attempt++) {
    const fixed: Env = {};
    for (const [name, choices] of Object.entries(level.fixed)) fixed[name] = choose(choices, rng);
    const solution: Settings = { values: {}, fns: {} };
    for (const c of level.free) {
      if (c.kind === "fn") {
        solution.fns[c.name] = choose(c.options, rng);
        continue;
      }
      const inset = (c.max - c.min) * 0.08;
      const [lo, hi] = c.solve ?? [c.min + inset, c.max - inset];
      solution.values[c.name] = roundTo(lo + rng() * (hi - lo), c.step);
    }
    const { x, y, env } = shotFor(level, fixed, solution);
    const onGreen = Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= PLANE - 1.5 && Math.abs(y) <= PLANE - 1.5;
    const awayFromTee = Math.hypot(x, y) >= 2.5;
    if (!onGreen || !awayFromTee || (level.accept && !level.accept(env, x, y))) continue;
    if (!isUnique(level, fixed, solution, { x, y })) continue;
    const hidden = chooseHidden(level, fixed, rng);
    const labels = Object.fromEntries(hidden.map((h) => [h.name, h.label]));
    return {
      level,
      fixed,
      solution,
      ...formulas(level, fixed, { reveal: labels }),
      masked: formulas(level, fixed, { mask: labels }),
      hidden,
      target: { x, y },
    };
  }
  throw new Error(`Could not generate a playable hole for "${level.name}"`);
}

export function computeShot(hole: Hole, { values, fns }: Settings) {
  const env = evaluateDefs(hole.defs, values, fns);
  return { x: evaluate(hole.x, env, fns), y: evaluate(hole.y, env, fns), env };
}

/* ---------------- Explore mode ---------------- */

/** Explore mode: every landing as one control sweeps its range with the other held fixed. */
export type CurvePoint = { x: number; y: number };
export type Curve = {
  /** Continuous pieces of the curve (broken at undefined points and asymptotes). */
  segments: CurvePoint[][];
  /** Discrete landings, one per option, when the swept control is a function choice. */
  dots: { p: CurvePoint; label: string }[];
  /** Where the current settings land. */
  current: CurvePoint | null;
};

/** Far enough past the plane that the cut is out of view, small enough for SVG to draw. */
export const CURVE_LIMIT = 60;

export function exploreCurve(hole: Hole, settings: Settings, sweep: Control): Curve {
  const at = (s: Settings) => {
    const p = computeShot(hole, s);
    return Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
  };
  const current = at(settings);
  if (sweep.kind === "fn") {
    const dots = sweep.options.flatMap((o) => {
      const p = at({ ...settings, fns: { ...settings.fns, [sweep.name]: o } });
      return p ? [{ p, label: o }] : [];
    });
    return { segments: [], dots, current };
  }
  const N = 600;
  const segments: CurvePoint[][] = [];
  let seg: CurvePoint[] = [];
  let prev: CurvePoint | null = null;
  for (let i = 0; i <= N; i++) {
    const v = sweep.min + ((sweep.max - sweep.min) * i) / N;
    const p = at({ ...settings, values: { ...settings.values, [sweep.name]: v } });
    const usable = p && Math.abs(p.x) <= CURVE_LIMIT && Math.abs(p.y) <= CURVE_LIMIT;
    // A big jump between neighbouring samples means an asymptote: don't draw across it.
    const jump = usable && prev && Math.hypot(p.x - prev.x, p.y - prev.y) > 8;
    if (!usable || jump) {
      if (seg.length > 1) segments.push(seg);
      seg = [];
    }
    if (usable) seg.push(p);
    prev = usable ? p : null;
  }
  if (seg.length > 1) segments.push(seg);
  return { segments, dots: [], current };
}

/* ---------------- Daily course (seeded) ---------------- */

/** Bump to invalidate stored dailies when LEVELS changes in a way that alters generation. */
export const DAILY_SALT = "v1";

/** Small, fast, seedable PRNG (mulberry32): the same seed gives the same stream everywhere. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a 32-bit hash of a string (UTF-16 code units), as an unsigned integer. */
export function hashSeed(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Hole `i` of the daily course for a local date (YYYY-MM-DD). Each hole has its own
 * RNG stream, so the order of play doesn't matter. Only the RNG changes: generateHole
 * still runs its accept / on-green / uniqueness checks, so there is still exactly one
 * perfect setting. If a seed can't produce a hole, the next salt is tried.
 */
export function dailyHole(date: string, i: number): Hole {
  let err: unknown;
  for (let k = 0; k < 5; k++) {
    try {
      return generateHole(LEVELS[i], mulberry32(hashSeed(`gd-${DAILY_SALT}|${date}|${i}|${k}`)));
    } catch (e) {
      err = e;
    }
  }
  throw err;
}
