import {
  v, num, add, sub, mul, div, pow, sin, cos, exp, neg, call,
  evaluate, evaluateDefs, varsOf, type Expr, type Env, type FnEnv, type FnName,
} from "./expr";

export type Slider = {
  kind: "slider";
  name: string;
  min: number;
  max: number;
  step: number;
  /** Range the hidden solution is drawn from (defaults to the slider range, inset slightly). */
  solve?: [number, number];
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
  blurb: string;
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
};

const s = (name: string, min: number, max: number, step = 0.1, solve?: [number, number]): Slider => ({
  kind: "slider", name, min, max, step, solve,
});
const fnChoice = (name: string, options: FnName[]): FnChoice => ({ kind: "fn", name, options });

export const sliders = (level: Level) => level.free.filter((c): c is Slider => c.kind === "slider");
export const fnChoices = (level: Level) => level.free.filter((c): c is FnChoice => c.kind === "fn");

export const PLANE = 10; // plane spans [-PLANE, PLANE] on both axes

export const LEVELS: Level[] = [
  {
    name: "Tee Off",
    blurb: "x is just a; y is b, shifted by a hidden amount. Get a feel for the green.",
    par: 2,
    free: [s("a", -8, 8), s("b", -8, 8)],
    fixed: { k: [-3, -2, -1, 1, 2, 3] },
    defs: [],
    x: v("a"),
    y: add("b", "k"),
    radius: 0.9,
  },
  {
    name: "Shared Slider",
    blurb: "a feeds both functions, so moving it moves x and y together.",
    par: 3,
    free: [s("a", -5, 5), s("b", -6, 6)],
    fixed: { k: [-2.5, -2, -1.5, 1.5, 2, 2.5], m: [-1.5, -1, 1, 1.5, 2] },
    defs: [],
    x: mul("k", "a"),
    y: add("a", mul("m", "b")),
    radius: 0.8,
  },
  {
    name: "Crosswind",
    blurb: "One slider pulls on both axes; the other only on one.",
    par: 3,
    free: [s("a", -4, 4), s("b", -8, 8)],
    fixed: { k: [-2.5, -2, -1.5, 1.5, 2, 2.5], m: [-3, -2, -1, 1, 2, 3] },
    defs: [],
    x: add(pow("a", 2), mul("k", "b")),
    y: sub("a", "m"),
    radius: 0.8,
  },
  {
    name: "Dogleg",
    blurb: "A hidden power bends the fairway. a only goes forward here.",
    par: 4,
    free: [s("a", 0, 4, 0.1, [0.5, 3.5]), s("b", -8, 8)],
    fixed: { p: [1.5, 2, 2.5, 3], k: [0.5, 1.5, 2, 2.5] },
    defs: [],
    x: sub(pow("a", "p"), "b"),
    y: add("b", mul("k", "a")),
    radius: 0.75,
  },
  {
    name: "Around the Bend",
    blurb: "One slider sets the direction, the other the distance.",
    par: 4,
    free: [s("a", -3.1, 3.1, 0.05, [-2.7, 2.7]), s("b", 0, 8, 0.1, [2, 6])],
    fixed: { h: [-3, -2, -1, 1, 2, 3], k: [-3, -2, -1, 1, 2, 3] },
    defs: [],
    x: add(mul("b", cos("a")), "h"),
    y: add(mul("b", sin("a")), "k"),
    radius: 0.7,
  },
  {
    name: "Intermediate",
    blurb: "Meet u, an intermediate variable. Both functions depend on it.",
    par: 5,
    free: [s("a", -4, 4, 0.1, [-2.5, 2.5]), s("b", -6, 6)],
    fixed: { p: [0.5, 1.5, 2], k: [-2, -1, 1, 2], m: [0.5, 1.5, 2] },
    defs: [{ name: "u", expr: add(mul("p", "a"), "k") }],
    x: add("u", "b"),
    y: sub(mul("m", exp(div("u", 2))), "b"),
    radius: 0.7,
  },
  {
    name: "Two Step",
    blurb: "A chain: a → u → v → (x, y).",
    par: 5,
    free: [s("a", -4, 4), s("b", -3, 3)],
    fixed: { h: [-2, -1.5, -1, -0.5, 0.5, 1, 1.5, 2] },
    defs: [
      { name: "u", expr: sub("a", "h") },
      { name: "v", expr: mul("b", "u") },
    ],
    x: add("v", mul(2, "u")),
    y: sub("v", div(pow("u", 3), 4)),
    radius: 0.65,
    accept: (env) => Math.abs(env.u) >= 0.5,
  },
  {
    name: "Bell Bunker",
    blurb: "A Gaussian bump. Stray too far from the peak and everything flattens.",
    par: 6,
    free: [s("a", -4, 4), s("b", 0, 8, 0.1, [2, 8])],
    fixed: { h: [-1.5, -1, -0.5, 0.5, 1, 1.5], k: [-6, -5, -4, -3, -2] },
    defs: [
      { name: "u", expr: sub("a", "h") },
      { name: "w", expr: exp(neg(pow("u", 2))) },
    ],
    x: add(mul(8, "w"), "k"),
    y: mul(mul("b", "u"), "w"),
    radius: 0.6,
    accept: (env, _x, y) => Math.abs(env.u) >= 0.4 && Math.abs(env.u) <= 1.6 && Math.abs(y) >= 1.5,
  },
  {
    name: "Club Selection",
    blurb: "One slider, one choice of club. Pick the right f, then dial in a.",
    par: 6,
    free: [s("a", -4, 4, 0.05, [-3, 3]), fnChoice("f", ["sin", "cos", "exp", "sqrt"])],
    fixed: { h: [-1.5, -1, 1, 1.5], k: [-3, -2, 2, 3] },
    defs: [
      { name: "u", expr: sub("a", "h") },
      { name: "w", expr: call("f", "u") },
    ],
    x: add(mul(2, "u"), "w"),
    y: add(sub(mul(3, "w"), "u"), "k"),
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
  const hidden: string[] = [];
  for (const eq of [...level.defs.map((d) => d.expr), level.x, level.y]) {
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

const roundTo = (x: number, step: number) => {
  const r = Math.round(x / step) * step;
  return Math.round(r * 1000) / 1000;
};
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
