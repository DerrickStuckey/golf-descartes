// The six Flight Range templates. Each is a parametric flight (x(t), y(t)), t ∈ [0, 1],
// that starts at the tee (every term carries a factor of t) and lands at t = 1. Uniqueness
// is argued on the t = 1 landing map below, and generateFlightHole also checks it with a
// full-grid sweep on every hole; hazards can only take sinking shots away.

import { abs, add, cos, div, mul, pow, sin, sub, type Env } from "../expr";
import type { Level, Settings, Slider } from "../levels";
import type { HazardRule } from "../engine/generate";

const s = (
  name: string, min: number, max: number, step = 0.1, solve?: [number, number], init?: number,
): Slider => ({ kind: "slider", name, min, max, step, solve, init });

/** 4t(1 − t): a bump that is 1 at t = ½ and exactly 0 at t = 0 and t = 1 in floating point. */
const bump = mul(mul(4, "t"), sub(1, "t"));

const pathTree = (offset: [number, number], size: [number, number], along: [number, number] = [0.3, 0.7]): HazardRule =>
  ({ kind: "tree", near: "path", along, offset, size });

export const FLIGHT_LEVELS: Level[] = [
  {
    name: "Lob",
    par: 2,
    flight: true,
    tier: 1,
    course: "Cartesian Links",
    lesson: "The ball flies along its formula. It lands where t = 1.",
    // Landing (a, b − ?): a translation of the controls, so one-to-one; only the setting
    // a = x, b = y + ? lands dead centre.
    free: [s("a", -8, 8), s("b", -4, 12)],
    fixed: { g: [0.5, 1, 1.5, 2, 3, 4] },
    bag: { g: "loft" },
    defs: [],
    x: mul("a", "t"),
    y: sub(mul("b", "t"), mul("g", pow("t", 2))),
    radius: 0.9,
    hazards: [pathTree([0.6, 1.2], [0.35, 0.6], [0.35, 0.65])],
  },
  {
    name: "Curveball",
    par: 3,
    flight: true,
    tier: 1,
    course: "Cartesian Links",
    lesson: "Some constants only bend the route. Hit the tree to learn them.",
    // Landing (a, ?₂·b): the bend ?₁·4t(1 − t) is exactly 0 at t = 1, so it never moves the
    // landing, and a ↦ x, b ↦ ?₂·b is one-to-one for ?₂ ≠ 0. ?₁ only shows in a contact:
    // a tree stop at (x, y, t) gives ?₁ = (x − a·t) / (4t(1 − t)). (w is ?₁ so the labels
    // read in order: x(t) carries ?₁, y(t) carries ?₂.)
    free: [s("a", -8, 8), s("b", -8, 8)],
    fixed: { m: [-2, -1.5, -1, 1, 1.5, 2], w: [-3, -2, -1.5, 1.5, 2, 3] },
    hide: ["w", "m"],
    defs: [],
    x: add(mul("a", "t"), mul("w", bump)),
    y: mul(mul("m", "b"), "t"),
    radius: 0.8,
    // Close to the curved route mid-flight, so a first swing aimed roughly at the pin
    // clips it about a third of the time (scripts/checks/flight.ts measures this).
    hazards: [pathTree([0.2, 0.4], [0.65, 0.95], [0.3, 0.7])],
  },
  {
    name: "Slice",
    par: 4,
    flight: true,
    tier: 2,
    course: "Polar Dunes",
    lesson: "The aim turns as the ball flies: by ? radians by the time it lands.",
    // θ(t) = ?·t, x = (a·cos θ − b·sin θ)·t, y = (a·sin θ + b·cos θ)·t. At t = 1 that is
    // Tilted Green: (a, b) rotated by ?, a rotation, so one-to-one. ? keeps clear of 0,
    // ±π/2 and ±π (same pool as Tilted Green).
    free: [s("a", -9, 9), s("b", -9, 9)],
    fixed: { r: [-2.6, -2.2, -1.1, -0.7, -0.4, 0.4, 0.7, 1.1, 2.2, 2.6] },
    bag: { r: "slice" },
    defs: [],
    x: mul(sub(mul("a", cos(mul("r", "t"))), mul("b", sin(mul("r", "t")))), "t"),
    y: mul(add(mul("a", sin(mul("r", "t"))), mul("b", cos(mul("r", "t")))), "t"),
    radius: 0.7,
    hazards: [pathTree([0.5, 1], [0.4, 0.6])],
  },
  {
    name: "Lob Wedge",
    par: 3,
    flight: true,
    tier: 2,
    course: "Back Nine",
    lesson: "Two lofts land at the same height, but only the lower one fits on the b slider.",
    // Landing (?₁·a, ?₂ + b − b²/8). x is one-to-one in a. y = b − b²/8 rises on [0, 4] and
    // falls again after, so b' = 8 − b lands at the same height: b is cut to [0, 3.8], where
    // the twin 8 − b ≥ 4.2 is always out of range (the mirror flag). The accept keeps the
    // pin off the flat top: dy/db = 1 − b/4 ≥ 0.15.
    free: [s("a", -6, 6), s("b", 0, 3.8, 0.1, [0.3, 3.4])],
    fixed: { k: [0.75, 1.25, 1.5, 2], h: [-4, -3, -2, 2, 3, 4] },
    hide: ["k", "h"],
    bag: { k: "carry" },
    defs: [],
    x: mul(mul("k", "a"), "t"),
    y: sub(mul(add("h", "b"), "t"), mul(div(pow("b", 2), 8), pow("t", 2))),
    radius: 0.7,
    accept: (env) => 1 - env.b / 4 >= 0.15,
    mirror: (st: Settings): Settings => ({ values: { ...st.values, b: Math.round((8 - st.values.b) * 1000) / 1000 }, fns: st.fns }),
    hazards: [{ kind: "water", near: "beyondPin", offset: [1.3, 1.8], size: [0.8, 1.2] }],
  },
  {
    name: "Spiral",
    par: 4,
    flight: true,
    tier: 2,
    course: "Polar Dunes",
    lesson: "Angle and distance, wound up along the way.",
    // Landing (b·cos(aπ) + ?₁, b·sin(aπ) + ?₂): Around the Bend's polar map, one-to-one for
    // b > 0 and a in (−1, 1). Its only twins are (−b, a ± 1), and b ≥ 0, so none is in
    // range; the pin keeps away from the a = ±1 seam (solve range ±0.85).
    free: [s("a", -1, 1, 0.025, [-0.85, 0.85]), s("b", 0, 8, 0.1, [2, 6])],
    fixed: { h: [-3, -2, -1, 1, 2, 3], k: [-3, -2, -1, 1, 2, 3] },
    defs: [],
    x: add(mul(mul("b", "t"), cos(mul(mul("a", "π"), "t"))), mul("h", "t")),
    y: add(mul(mul("b", "t"), sin(mul(mul("a", "π"), "t"))), mul("k", "t")),
    radius: 0.7,
    accept: (env: Env) => {
      const twin = { a: env.a > 0 ? env.a - 1 : env.a + 1, b: -env.b };
      return !(twin.b >= 0 && twin.b <= 8 && twin.a >= -1 && twin.a <= 1);
    },
    hazards: [pathTree([0.4, 0.9], [0.4, 0.6])],
  },
  {
    name: "Bounce",
    par: 5,
    flight: true,
    tier: 3,
    course: "Back Nine",
    lesson: "The hops die away by the landing. Read them off the trees.",
    // Landing (a + ?₁, ?₂·b): the hops ?₃·|sin(2πt)|·(1 − t) are exactly 0 at t = 1 (the
    // (1 − t) factor), so a translation in x and a scale (?₂ ≠ 0) in y: one-to-one. ?₃ is
    // route only, learnt from tree contacts.
    free: [s("a", -8, 8), s("b", -6, 6)],
    fixed: { h: [-3, -2, -1, 1, 2, 3], m: [-2, -1.5, -1, 1, 1.5, 2], c: [1, 1.5, 2, 2.5, 3] },
    hide: ["h", "m", "c"],
    defs: [],
    x: mul(add("a", "h"), "t"),
    y: add(mul(mul("m", "b"), "t"), mul(mul("c", abs(sin(mul(mul(2, "π"), "t")))), sub(1, "t"))),
    radius: 0.65,
    // The tree sits early in the flight, where the hop term is large: ?₃ = (y − ?₂·b·t) /
    // (|sin 2πt|·(1 − t)) divides by that term, so a contact near the t = ½ node (or the
    // t = 1 landing) would say almost nothing about ?₃.
    hazards: [pathTree([0.3, 0.6], [0.45, 0.7], [0.18, 0.34])],
  },
];
