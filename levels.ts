import {
  v, num, add, sub, mul, div, pow, sin, cos, exp, neg,
  evaluate, evaluateDefs, type Expr, type Env,
} from "./expr";

export type Slider = {
  name: string;
  min: number;
  max: number;
  step: number;
  /** Range the hidden solution is drawn from (defaults to the slider range, inset slightly). */
  solve?: [number, number];
};

export type Level = {
  name: string;
  blurb: string;
  par: number;
  /**
   * Exactly two free variables, one per target coordinate. Each level is built so
   * that, over the slider ranges, exactly one setting of these lands dead center.
   */
  free: [Slider, Slider];
  /** The other variables, re-rolled from these choices every time the hole is played. */
  fixed: Record<string, number[]>;
  /** Intermediate variables, evaluated in order before y and z. */
  defs: { name: string; expr: Expr }[];
  y: Expr;
  z: Expr;
  radius: number;
  /** Optional extra constraint on a generated solution (e.g. keep away from a degenerate point). */
  accept?: (env: Env, y: number, z: number) => boolean;
};

const s = (name: string, min: number, max: number, step = 0.1, solve?: [number, number]): Slider => ({
  name, min, max, step, solve,
});

export const PLANE = 10; // plane spans [-PLANE, PLANE] on both axes

export const LEVELS: Level[] = [
  {
    name: "Tee Off",
    blurb: "y and z are just your two sliders. Get a feel for the green.",
    par: 2,
    free: [s("a", -8, 8), s("b", -8, 8)],
    fixed: {},
    defs: [],
    y: v("a"),
    z: v("b"),
    radius: 0.9,
  },
  {
    name: "Shared x",
    blurb: "x feeds both functions, so moving it moves y and z together.",
    par: 3,
    free: [s("x", -5, 5), s("b", -6, 6)],
    fixed: { a: [-2.5, -2, -1.5, 1.5, 2, 2.5] },
    defs: [],
    y: mul("a", "x"),
    z: add("x", "b"),
    radius: 0.8,
  },
  {
    name: "Crosswind",
    blurb: "One slider pulls on both axes; the other only on one.",
    par: 3,
    free: [s("a", -8, 8), s("b", -8, 8)],
    fixed: { x: [-2.5, -2, -1.5, 1.5, 2, 2.5] },
    defs: [],
    y: add(mul("x", "a"), "b"),
    z: sub("a", "x"),
    radius: 0.8,
  },
  {
    name: "Dogleg",
    blurb: "A square bends the fairway. x only goes forward here.",
    par: 4,
    free: [s("x", 0, 4, 0.1, [0.5, 3.5]), s("a", -8, 8)],
    fixed: { c: [0.5, 1.5, 2, 2.5] },
    defs: [],
    y: sub(pow("x", 2), "a"),
    z: add("a", mul("c", "x")),
    radius: 0.75,
  },
  {
    name: "Around the Bend",
    blurb: "One slider sets the direction, the other the distance.",
    par: 4,
    free: [s("x", -3.1, 3.1, 0.05, [-2.7, 2.7]), s("a", 0, 8, 0.1, [2, 6])],
    fixed: { h: [-3, -2, -1, 1, 2, 3], k: [-3, -2, -1, 1, 2, 3] },
    defs: [],
    y: add(mul("a", cos("x")), "h"),
    z: add(mul("a", sin("x")), "k"),
    radius: 0.7,
  },
  {
    name: "Intermediate",
    blurb: "Meet u, an intermediate variable. Both functions depend on it.",
    par: 5,
    free: [s("x", -4, 4, 0.1, [-2.5, 2.5]), s("b", -6, 6)],
    fixed: { p: [0.5, 1.5, 2], k: [-2, -1, 1, 2], c: [0.5, 1.5, 2] },
    defs: [{ name: "u", expr: add(mul("p", "x"), "k") }],
    y: add("u", "b"),
    z: sub(mul("c", exp(div("u", 2))), "b"),
    radius: 0.7,
  },
  {
    name: "Two Step",
    blurb: "A chain: x → u → v → (y, z).",
    par: 5,
    free: [s("x", -4, 4), s("b", -3, 3)],
    fixed: { a: [-2, -1.5, -1, -0.5, 0.5, 1, 1.5, 2] },
    defs: [
      { name: "u", expr: sub("x", "a") },
      { name: "v", expr: mul("b", "u") },
    ],
    y: add("v", mul(2, "u")),
    z: sub("v", div(pow("u", 3), 4)),
    radius: 0.65,
    accept: (env) => Math.abs(env.u) >= 0.5,
  },
  {
    name: "Bell Bunker",
    blurb: "A Gaussian bump. Stray too far from the peak and everything flattens.",
    par: 6,
    free: [s("x", -4, 4), s("c", 0, 8, 0.1, [2, 8])],
    fixed: { a: [-1.5, -1, -0.5, 0.5, 1, 1.5], b: [-6, -5, -4, -3, -2] },
    defs: [
      { name: "u", expr: sub("x", "a") },
      { name: "w", expr: exp(neg(pow("u", 2))) },
    ],
    y: add(mul(8, "w"), "b"),
    z: mul(mul("c", "u"), "w"),
    radius: 0.6,
    accept: (env, _y, z) => Math.abs(env.u) >= 0.4 && Math.abs(env.u) <= 1.6 && Math.abs(z) >= 1.5,
  },
];

/* ---------------- Generating a concrete hole ---------------- */

/** Replace fixed variables with numbers, tidying `+ -3` into `- 3` and vice versa. */
export function substitute(e: Expr, fixed: Env): Expr {
  switch (e.kind) {
    case "num":
      return e;
    case "var":
      return e.name in fixed ? num(fixed[e.name]) : e;
    case "neg":
      return neg(substitute(e.arg, fixed));
    case "fn":
      return { ...e, arg: substitute(e.arg, fixed) };
    case "bin": {
      const left = substitute(e.left, fixed);
      const right = substitute(e.right, fixed);
      if ((e.op === "+" || e.op === "-") && right.kind === "num" && right.value < 0) {
        return { kind: "bin", op: e.op === "+" ? "-" : "+", left, right: num(-right.value) };
      }
      return { ...e, left, right };
    }
  }
}

export type Hole = {
  level: Level;
  fixed: Env;
  solution: Env;
  defs: { name: string; expr: Expr }[];
  y: Expr;
  z: Expr;
  target: { y: number; z: number };
};

const roundTo = (x: number, step: number) => {
  const r = Math.round(x / step) * step;
  return Math.round(r * 1000) / 1000;
};
const choose = <T,>(xs: T[], rng: () => number) => xs[Math.floor(rng() * xs.length)];

export function generateHole(level: Level, rng: () => number = Math.random): Hole {
  for (let attempt = 0; attempt < 500; attempt++) {
    const fixed: Env = {};
    for (const [name, choices] of Object.entries(level.fixed)) fixed[name] = choose(choices, rng);
    const solution: Env = {};
    for (const sl of level.free) {
      const inset = (sl.max - sl.min) * 0.08;
      const [lo, hi] = sl.solve ?? [sl.min + inset, sl.max - inset];
      solution[sl.name] = roundTo(lo + rng() * (hi - lo), sl.step);
    }
    const env = evaluateDefs(level.defs, { ...fixed, ...solution });
    const y = evaluate(level.y, env);
    const z = evaluate(level.z, env);
    const onGreen = Number.isFinite(y) && Number.isFinite(z) && Math.abs(y) <= PLANE - 1.5 && Math.abs(z) <= PLANE - 1.5;
    const awayFromTee = Math.hypot(y, z) >= 2.5;
    if (!onGreen || !awayFromTee || (level.accept && !level.accept(env, y, z))) continue;
    return {
      level,
      fixed,
      solution,
      defs: level.defs.map((d) => ({ name: d.name, expr: substitute(d.expr, fixed) })),
      y: substitute(level.y, fixed),
      z: substitute(level.z, fixed),
      target: { y, z },
    };
  }
  throw new Error(`Could not generate a playable hole for "${level.name}"`);
}

export function computeShot(hole: Hole, values: Env) {
  const env = evaluateDefs(hole.defs, values);
  return { y: evaluate(hole.y, env), z: evaluate(hole.z, env), env };
}
