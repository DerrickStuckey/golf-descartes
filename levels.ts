import {
  v, add, sub, mul, div, pow, sin, cos, exp, neg,
  evaluate, evaluateDefs, type Expr,
} from "./expr";

export type Slider = {
  name: string;
  min: number;
  max: number;
  step: number;
  init: number;
};

export type Level = {
  name: string;
  blurb: string;
  par: number;
  sliders: Slider[];
  /** Intermediate variables, evaluated in order before y and z. */
  defs: { name: string; expr: Expr }[];
  y: Expr;
  z: Expr;
  radius: number;
  /** A known solution; the hole is placed where this lands. */
  solution: Record<string, number>;
};

const s = (name: string, min: number, max: number, init = 0, step = 0.1): Slider => ({
  name, min, max, step, init,
});

export const PLANE = 10; // plane spans [-PLANE, PLANE] on both axes

export const LEVELS: Level[] = [
  {
    name: "Tee Off",
    blurb: "y and z are just your two sliders. Get a feel for the green.",
    par: 2,
    sliders: [s("a", -8, 8), s("b", -8, 8)],
    defs: [],
    y: v("a"),
    z: v("b"),
    radius: 0.9,
    solution: { a: 4, b: -3 },
  },
  {
    name: "Shared x",
    blurb: "Now x feeds both functions. Moving it moves y and z together.",
    par: 3,
    sliders: [s("x", -5, 5), s("a", -3, 3), s("b", -5, 5)],
    defs: [],
    y: mul("a", "x"),
    z: add("x", "b"),
    radius: 0.8,
    solution: { x: 2, a: 1.5, b: -4 },
  },
  {
    name: "Crosswind",
    blurb: "One parameter pulls on both axes.",
    par: 3,
    sliders: [s("x", -5, 5), s("a", -4, 4), s("b", -5, 5)],
    defs: [],
    y: add(mul("a", "x"), "b"),
    z: sub("a", "x"),
    radius: 0.8,
    solution: { a: 2, x: 1.5, b: -1 },
  },
  {
    name: "Dogleg",
    blurb: "A square bends the fairway.",
    par: 4,
    sliders: [s("x", -4, 4), s("a", -5, 5)],
    defs: [],
    y: sub(pow("x", 2), "a"),
    z: mul("a", "x"),
    radius: 0.75,
    solution: { x: 2, a: 3 },
  },
  {
    name: "Wave Hazard",
    blurb: "Trig makes things loop back on themselves.",
    par: 4,
    sliders: [s("x", -3.2, 3.2, 0, 0.05), s("a", -6, 6), s("b", -6, 6)],
    defs: [],
    y: mul("a", sin("x")),
    z: add(mul("b", cos("x")), "a"),
    radius: 0.7,
    solution: { x: 1, a: 4, b: -3 },
  },
  {
    name: "Intermediate",
    blurb: "Meet u, an intermediate variable. Both functions depend on it.",
    par: 5,
    sliders: [s("x", -3, 3), s("a", -2, 2), s("b", -3, 3), s("c", -6, 6)],
    defs: [{ name: "u", expr: add(mul("a", "x"), "b") }],
    y: sub(div(pow("u", 2), 4), 2),
    z: mul(sin("u"), "c"),
    radius: 0.7,
    solution: { a: 1, x: 1.5, b: 0.5, c: 5 },
  },
  {
    name: "Two Step",
    blurb: "A chain: x → u → v → (y, z).",
    par: 5,
    sliders: [s("x", -4, 4), s("a", -4, 4), s("b", -3, 3)],
    defs: [
      { name: "u", expr: sub("x", "a") },
      { name: "v", expr: mul("u", "b") },
    ],
    y: add("v", mul(sin("u"), 3)),
    z: sub("v", pow("u", 2)),
    radius: 0.65,
    solution: { x: 2, a: -1, b: 1.5 },
  },
  {
    name: "Bell Bunker",
    blurb: "A Gaussian bump. Stray too far from the peak and everything flattens.",
    par: 6,
    sliders: [s("x", -4, 4), s("a", -4, 4), s("b", -6, 6), s("c", -8, 8)],
    defs: [
      { name: "u", expr: sub("x", "a") },
      { name: "w", expr: exp(neg(pow("u", 2))) },
    ],
    y: add(sub(mul(8, "w"), 4), "b"),
    z: mul(mul("c", "u"), "w"),
    radius: 0.6,
    solution: { x: 1, a: 0.5, b: -1, c: 6 },
  },
];

export function computeShot(level: Level, values: Record<string, number>) {
  const env = evaluateDefs(level.defs, values);
  return { y: evaluate(level.y, env), z: evaluate(level.z, env), env };
}

export function holePosition(level: Level) {
  const { y, z } = computeShot(level, level.solution);
  return { y, z };
}
