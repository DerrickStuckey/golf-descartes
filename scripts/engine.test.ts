// Engine tests: `npm test` (node:test, no dependencies; see scripts/ts-hooks.mjs).

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  compile, compileFormulas, evaluate, evaluateDefs, num, v, varsOf,
  type Env, type Expr, type FnEnv, type FnName,
} from "../app/expr";
import { LEVELS, dailyHole, generateHole, mulberry32, type Level, type Slider } from "../app/levels";
import { verifyUnique } from "../app/engine/solve";
import { samplePath } from "../app/engine/flight";
import { firstContact, resolveFlight, type Hazard } from "../app/engine/hazards";
import type { Point } from "../app/engine/types";

const FN_NAMES: FnName[] = ["sin", "cos", "exp", "sqrt", "abs"];

function callNames(e: Expr, out: Set<string> = new Set()): Set<string> {
  switch (e.kind) {
    case "call": out.add(e.name); callNames(e.arg, out); break;
    case "neg": case "fn": callNames(e.arg, out); break;
    case "bin": callNames(e.left, out); callNames(e.right, out); break;
  }
  return out;
}

/** A random value biased toward the awkward ones: 0, integers, negatives, tiny numbers. */
function randomValue(rng: () => number): number {
  const r = rng();
  if (r < 0.05) return 0;
  if (r < 0.25) return Math.round((rng() - 0.5) * 16);
  if (r < 0.3) return (rng() - 0.5) * 1e-6;
  return (rng() - 0.5) * 20;
}

const checkSolver = (level: Level, seed: number) => {
  const hole = generateHole(level, mulberry32(seed));
  const run = compileFormulas(hole.defs, hole.x, hole.y);
  return verifyUnique((s) => run(s.values, s.fns), level.free, hole.solution, hole.target, level.radius);
};

const byName = (name: string): Level => {
  const level = LEVELS.find((l) => l.name === name);
  assert.ok(level, `level ${name} exists`);
  return level;
};

test("compile(e) matches evaluate(e) on 1000 random envs for every LEVELS formula", () => {
  const rng = mulberry32(12345);
  for (const level of LEVELS) {
    const exprs = [level.x, level.y, ...level.defs.map((d) => d.expr)];
    for (const e of exprs) {
      const names = [...varsOf(e)];
      const calls = [...callNames(e)];
      const f = compile(e);
      for (let k = 0; k < 1000; k++) {
        const env: Env = {};
        for (const n of names) if (n !== "π") env[n] = randomValue(rng);
        const fns: FnEnv = {};
        for (const c of calls) fns[c] = FN_NAMES[Math.floor(rng() * FN_NAMES.length)];
        const want = evaluate(e, env, fns);
        const got = f(env, fns);
        assert.ok(Object.is(got, want), `${level.name}: compiled ${got} vs evaluated ${want} at ${JSON.stringify(env)}`);
      }
    }
  }
});

test("compileFormulas matches evaluateDefs + evaluate on generated holes", () => {
  for (const level of LEVELS) {
    for (let seed = 0; seed < 20; seed++) {
      const hole = generateHole(level, mulberry32(seed));
      const run = compileFormulas(hole.defs, hole.x, hole.y);
      const rng = mulberry32(seed + 1);
      for (let k = 0; k < 50; k++) {
        const values: Env = {};
        const fns: FnEnv = {};
        for (const c of level.free) {
          if (c.kind === "fn") fns[c.name] = c.options[Math.floor(rng() * c.options.length)];
          else values[c.name] = c.min + rng() * (c.max - c.min);
        }
        const env = evaluateDefs(hole.defs, values, fns);
        const got = run(values, fns);
        assert.ok(Object.is(got.x, evaluate(hole.x, env, fns)), `${level.name} x`);
        assert.ok(Object.is(got.y, evaluate(hole.y, env, fns)), `${level.name} y`);
      }
    }
  }
});

test("verifyUnique accepts generated classic holes", () => {
  for (const level of LEVELS) {
    for (let seed = 0; seed < 100; seed++) {
      const r = checkSolver(level, seed);
      assert.equal(r.exact, 1, `${level.name} seed ${seed}: exactly one perfect setting`);
      assert.ok(r.ok, `${level.name} seed ${seed}: ${r.rivals.length} rivals`);
      assert.equal(r.rivals.length, 0);
    }
  }
});

test("verifyUnique rejects known-bad variants and reports rivals", () => {
  const downhill = byName("Downhill");
  const reciprocal = byName("Reciprocal");
  const wideB: Slider = { kind: "slider", name: "b", min: -7, max: 7, step: 0.1 };
  const variants: { level: Level; minRejected: number }[] = [
    // Without accept(), y = 7 - (b + ?)² often has its mirror -2? - b on the slider too.
    { level: { ...downhill, name: "Downhill without accept", accept: undefined }, minRejected: 60 },
    // b in [-7, 7] puts the mirror on the slider almost always, accept() or not.
    { level: { ...downhill, name: "Downhill b in [-7, 7]", free: [downhill.free[0], wideB] }, minRejected: 250 },
    // Without accept(), pins near y = 0 are reached from both sides of the asymptote.
    { level: { ...reciprocal, name: "Reciprocal without accept", accept: undefined }, minRejected: 100 },
  ];
  for (const { level, minRejected } of variants) {
    let rejected = 0;
    let withRivals = 0;
    for (let seed = 0; seed < 300; seed++) {
      const r = checkSolver(level, seed);
      if (r.ok) continue;
      rejected++;
      if (r.rivals.length > 0) withRivals++;
      // A rejection names its reason: a rival basin, or a second exact setting (a mirror
      // so close to the solution that it sits inside the solution's own basin).
      assert.ok(r.rivals.length > 0 || r.exact > 1, `${level.name} seed ${seed}: rejected (exact=${r.exact}) with no reason`);
    }
    assert.ok(rejected >= minRejected, `${level.name}: rejected only ${rejected}/300 (want >= ${minRejected})`);
    assert.ok(withRivals >= 20, `${level.name}: only ${withRivals}/${rejected} rejections report rivals`);
  }
});

test("dailyHole('2026-01-01', 0..8) matches the claude/golf-bigger snapshot", () => {
  // Taken from claude/golf-bigger (commit 028d1c8) before any engine change. Any drift
  // here means the Daily RNG consumption order, DAILY_SALT or a classic level changed.
  const snapshot = [
    { level: "Tee Off", target: { x: 4.4, y: 1.4 }, fixed: { k: 3, m: -2 }, solution: { values: { a: 1.4, b: -0.7 }, fns: {} }, hidden: ["k", "m"] },
    { level: "Shared Slider", target: { x: 7, y: 3.4 }, fixed: { k: 2.5, m: 1.5 }, solution: { values: { a: 2.8, b: 0.4 }, fns: {} }, hidden: ["k", "m"] },
    { level: "Downhill", target: { x: -1.1100000000000003, y: 2.59 }, fixed: { k: -4, m: -1 }, solution: { values: { a: 1.7, b: 3.1 }, fns: {} }, hidden: ["k", "m"] },
    { level: "Dogleg", target: { x: -3.885046584300227, y: 7.2 }, fixed: { p: 1.5, k: 0.5 }, solution: { values: { a: 1.8, b: 6.3 }, fns: {} }, hidden: ["p", "k"] },
    { level: "Inflection Point", target: { x: 5.6, y: -5.375 }, fixed: { c: 1, k: -2, h: -1 }, solution: { values: { a: 4.6, b: -4 }, fns: {} }, hidden: ["c", "k", "h"] },
    { level: "Around the Bend", target: { x: 4.333452377915607, y: 1.3334523779156067 }, fixed: { h: 2, k: -1 }, solution: { values: { a: 0.25, b: 3.3 }, fns: {} }, hidden: ["h", "k"] },
    { level: "Reciprocal", target: { x: 2.0833333333333335, y: 3.3333333333333353 }, fixed: { k: -5, m: -2 }, solution: { values: { a: -2.4, b: 2.3 }, fns: {} }, hidden: ["k", "m"] },
    { level: "Tilted Green", target: { x: 5.801945108470665, y: 2.7032263978981317 }, fixed: { t: -2.2 }, solution: { values: { a: -5.6, b: 3.1 }, fns: {} }, hidden: ["t"] },
    { level: "Club Selection", target: { x: -3.35, y: 2.0500000000000007 }, fixed: { h: -2, k: -2 }, solution: { values: { a: -1.35 }, fns: { f: "abs" } }, hidden: ["h", "k"] },
  ];
  for (let i = 0; i < 9; i++) {
    const h = dailyHole("2026-01-01", i);
    assert.deepEqual(
      { level: h.level.name, target: h.target, fixed: h.fixed, solution: h.solution, hidden: h.hidden.map((x) => x.name) },
      snapshot[i],
      `daily hole ${i}`,
    );
  }
});

// A straight flight along the x axis: (x, y) = (t, 0), sampled at t = i/48.
const line = { defs: [], x: v("t"), y: num(0) };
const linePath = () => samplePath(line, { values: {}, fns: {} }, {}, { flight: true });
const box = (x0: number, x1: number, y0: number, y1: number): Point[] =>
  [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const close = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-12, `${msg ?? ""} ${a} vs ${b}`);

test("flight path is sampled at t = i/48 and lands at exactly t = 1", () => {
  const path = linePath();
  assert.equal(path.length, 49);
  assert.deepEqual(path[0], { x: 0, y: 0 });
  assert.deepEqual(path[48], { x: 1, y: 0 });
});

test("firstContact: exact interpolated t between samples", () => {
  const path = linePath();
  // 0.3 and 0.4 are not sample points (0.3·48 = 14.4, 0.4·48 = 19.2).
  const wall: Hazard = { kind: "wall", a: { x: 0.3, y: -1 }, b: { x: 0.3, y: 1 } };
  const c = firstContact(path, [wall]);
  assert.ok(c);
  close(c.t, 0.3, "wall t");
  close(c.at.x, 0.3, "wall x");
  close(c.at.y, 0, "wall y");
  assert.equal(c.i, 14);
  const tree: Hazard = { kind: "tree", c: { x: 0.5, y: 0 }, r: 0.1 };
  const d = firstContact(path, [tree]);
  assert.ok(d);
  close(d.t, 0.4, "tree t");
  close(d.at.x, 0.4, "tree x");
  assert.equal(d.i, 19);
  // t is the curve's own parameter: re-evaluating the formula at t gives the contact point.
  const at = compileFormulas(line.defs, line.x, line.y)({}, {}, { t: d.t });
  close(at.x, d.at.x);
  close(at.y, d.at.y);
});

test("firstContact: earliest contact along the path wins, not array order", () => {
  const path = linePath();
  const tree: Hazard = { kind: "tree", c: { x: 0.5, y: 0 }, r: 0.1 }; // touched at t = 0.4
  const wall: Hazard = { kind: "wall", a: { x: 0.3, y: -1 }, b: { x: 0.3, y: 1 } }; // t = 0.3
  assert.equal(firstContact(path, [tree, wall])?.hazard, wall);
  // Both inside segment 19 (t in [0.3958, 0.4167]): the smaller in-segment s wins.
  const lateWall: Hazard = { kind: "wall", a: { x: 0.41, y: -1 }, b: { x: 0.41, y: 1 } };
  const c = firstContact(path, [lateWall, tree]);
  assert.equal(c?.hazard, tree);
  close(c!.t, 0.4);
  // A hazard off the path is never a contact.
  assert.equal(firstContact(path, [{ kind: "tree", c: { x: 0.5, y: 2 }, r: 0.1 }]), null);
});

test("water is checked only at the landing point", () => {
  const path = linePath();
  const pond: Hazard = { kind: "water", poly: box(0.4, 0.6, -1, 1) }; // the ball flies over it
  assert.equal(firstContact(path, [pond]), null);
  const over = resolveFlight(path, [pond], { x: 5, y: 5 }, 0.5);
  assert.equal(over.status, "ok");
  assert.equal(over.penalty, 0);
  assert.deepEqual(over.rest, { x: 1, y: 0 });

  const landingPond: Hazard = { kind: "water", poly: box(0.9, 1.1, -1, 1) };
  const wet = resolveFlight(path, [landingPond], { x: 5, y: 5 }, 0.5);
  assert.equal(wet.status, "water");
  assert.equal(wet.penalty, 1);
  assert.deepEqual(wet.rest, { x: 1, y: 0 });
  assert.equal(wet.contact, undefined);
});

test("resolveFlight: a tree or wall stops the ball at the contact point", () => {
  const path = linePath();
  const tree: Hazard = { kind: "tree", c: { x: 0.5, y: 0 }, r: 0.1 };
  const r = resolveFlight(path, [tree], { x: 1, y: 0 }, 0.5); // would be "in" without the tree
  assert.equal(r.status, "blocked");
  assert.equal(r.penalty, 0);
  close(r.rest.x, 0.4);
  close(r.contact!.t, 0.4);
  assert.equal(resolveFlight(path, [], { x: 1, y: 0 }, 0.5).status, "in");
});
