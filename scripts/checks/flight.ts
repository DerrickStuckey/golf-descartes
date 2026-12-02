// Flight Range checks (loaded by scripts/verify.ts). For each template and seed:
// - generateFlightHole succeeds (strict: any failure counts, so the ≥ 95% bar is exceeded);
// - the solution path is clear of hazards with the required clearances and resolves to "in";
// - an independent collision sweep through resolveFlight: over EVERY grid setting, the
//   shots that resolve "in" are exactly the solution's basin (inside the 6% box, or joined to
//   the solution one slider notch at a time through "in" shots), and exactly one lands dead
//   centre. Shots whose t = 1 landing is outside the cup can never resolve "in" (resolveFlight
//   only returns "in" for a landing within the radius), so for most seeds only those inside
//   the cup are traced; the first FULL_SEEDS seeds trace every grid setting.
// - the masked formulas show every hidden constant only as its label.
// - every water hazard is reachable (some grid setting lands in it).
// A final `flight/~summary` check reports generation timing (flags > 30 ms) and the rate
// at which a first swing aimed roughly at the pin hits a path hazard (the route clue).
//
// Only types are imported from ../verify (a runtime import would deadlock; see verify.ts).

import type { Check } from "../verify";
import { mulberry32, type Level, type Settings } from "../../app/levels";
import { varsOf, type Expr } from "../../app/expr";
import { FLIGHT_LEVELS } from "../../app/holes/flight";
import { generateFlightHole, hazardClearance, type FlightHole } from "../../app/engine/generate";
import { compiledOf, samplePath } from "../../app/engine/flight";
import { inPolygon, resolveFlight } from "../../app/engine/hazards";
import { EXACT_TOL, settingsGrid } from "../../app/engine/solve";

const FULL_SEEDS = 5;
const SLOW_MS = 30;
/** Bounds on the mean first-swing hit rate for templates whose rule set includes a path tree. */
const TOUCH_RANGE: Record<string, [number, number]> = { Curveball: [0.2, 0.4] };

type Stats = { runs: number; genMs: number; touches: number; swings: number };
const stats = new Map<string, Stats>();

/** Count masked nodes per label in an expression. */
function masks(e: Expr, out: Map<string, number>): Map<string, number> {
  switch (e.kind) {
    case "num":
      if (e.mask) out.set(e.mask, (out.get(e.mask) ?? 0) + 1);
      break;
    case "neg":
    case "fn":
    case "call":
      masks(e.arg, out);
      break;
    case "bin":
      masks(e.left, out);
      masks(e.right, out);
      break;
  }
  return out;
}

function occurrences(e: Expr, name: string): number {
  switch (e.kind) {
    case "var": return e.name === name ? 1 : 0;
    case "num": return 0;
    case "neg":
    case "fn":
    case "call": return occurrences(e.arg, name);
    case "bin": return occurrences(e.left, name) + occurrences(e.right, name);
  }
}

export function checkMasking(level: Level, hole: FlightHole): string | null {
  const exprs = [...hole.masked.defs.map((d) => d.expr), hole.masked.x, hole.masked.y];
  const found = new Map<string, number>();
  for (const e of exprs) masks(e, found);
  const src = [...level.defs.map((d) => d.expr), level.x, level.y];
  for (const h of hole.hidden) {
    const want = src.reduce((n, e) => n + occurrences(e, h.name), 0);
    if ((found.get(h.label) ?? 0) !== want) return `hidden ${h.name} masked ${found.get(h.label) ?? 0}/${want} times`;
  }
  for (const e of exprs) {
    const leaked = [...varsOf(e)].filter((n) => n in hole.fixed);
    if (leaked.length) return `masked formula still names ${leaked.join(", ")}`;
  }
  return null;
}

export function collisionSweep(level: Level, hole: FlightHole, full: boolean): string | null {
  const grid = settingsGrid(level.free);
  const land = compiledOf(hole);
  const one = { t: 1 };
  const inCup = new Uint8Array(grid.length);
  let exact = 0;
  for (let i = 0; i < grid.length; i++) {
    const s = grid[i];
    if (!full) {
      const p = land(s.values, s.fns, one);
      if (!(Math.hypot(p.x - hole.target.x, p.y - hole.target.y) <= level.radius)) continue;
    }
    const path = samplePath(hole, s, {}, { flight: true });
    const r = resolveFlight(path, hole.hazards, hole.target, level.radius);
    if (r.status !== "in") continue;
    inCup[i] = 1;
    if (Math.hypot(r.rest.x - hole.target.x, r.rest.y - hole.target.y) <= EXACT_TOL) exact++;
  }
  if (exact !== 1) return `${exact} settings sink dead centre`;

  // Flood fill the solution's basin through "in" settings (last control varies fastest).
  const ctl = level.free;
  const dims = ctl.map((c) => (c.kind === "fn" ? c.options.length : Math.round((c.max - c.min) / c.step) + 1));
  const strides = dims.map((_, k) => dims.slice(k + 1).reduce((a, b) => a * b, 1));
  let start = 0;
  ctl.forEach((c, k) => {
    const idx = c.kind === "fn" ? c.options.indexOf(hole.solution.fns[c.name]) : Math.round((hole.solution.values[c.name] - c.min) / c.step);
    start += idx * strides[k];
  });
  if (!inCup[start]) return "solution grid setting does not sink";
  const basin = new Uint8Array(grid.length);
  basin[start] = 1;
  const stack = [start];
  while (stack.length) {
    const i = stack.pop()!;
    ctl.forEach((c, k) => {
      if (c.kind === "fn") return;
      const pos = Math.floor(i / strides[k]) % dims[k];
      for (const d of [-1, 1]) {
        const j = i + d * strides[k];
        if (pos + d >= 0 && pos + d < dims[k] && inCup[j] && !basin[j]) {
          basin[j] = 1;
          stack.push(j);
        }
      }
    });
  }
  const sol = hole.solution;
  for (let i = 0; i < grid.length; i++) {
    if (!inCup[i] || basin[i]) continue;
    const s = grid[i];
    const inBox = ctl.every((c) =>
      c.kind === "fn" ? s.fns[c.name] === sol.fns[c.name] : Math.abs(s.values[c.name] - sol.values[c.name]) <= (c.max - c.min) * 0.06);
    if (!inBox) return `rival sinks: ${JSON.stringify(s.values)} ${JSON.stringify(s.fns)}`;
  }
  return null;
}

/** Swings aimed roughly at the pin: each slider within ±30% of its range of the solution. */
function touchRate(level: Level, hole: FlightHole, seed: number): [number, number] {
  const rng = mulberry32(seed ^ 0x5eed);
  let touches = 0;
  const n = 40;
  for (let k = 0; k < n; k++) {
    const s: Settings = { values: { ...hole.solution.values }, fns: hole.solution.fns };
    for (const c of level.free) {
      if (c.kind !== "slider") continue;
      const w = 0.3 * (c.max - c.min);
      s.values[c.name] = Math.min(c.max, Math.max(c.min, s.values[c.name] + (rng() * 2 - 1) * w));
    }
    const r = resolveFlight(samplePath(hole, s, {}, { flight: true }), hole.hazards, hole.target, level.radius);
    if (r.status === "blocked") touches++;
  }
  return [touches, n];
}

function templateCheck(level: Level): Check {
  const st: Stats = { runs: 0, genMs: 0, touches: 0, swings: 0 };
  stats.set(level.name, st);
  return {
    name: `flight/${level.name}`,
    run(seed) {
      const t0 = performance.now();
      let hole: FlightHole;
      try {
        hole = generateFlightHole(level, mulberry32(seed));
      } catch (e) {
        return `generation failed: ${(e as Error).message}`;
      } finally {
        st.runs++;
        st.genMs += performance.now() - t0;
      }
      const solPath = samplePath(hole, hole.solution, {}, { flight: true });
      const clear = hazardClearance(hole.hazards, solPath, hole.target, level.radius);
      if (clear) return `clearance: ${clear}`;
      const r = resolveFlight(solPath, hole.hazards, hole.target, level.radius);
      if (r.status !== "in") return `solution resolves "${r.status}"`;
      if ((level.hazards?.length ?? 0) !== hole.hazards.length) return "missing hazards";
      const masked = checkMasking(level, hole);
      if (masked) return masked;
      if (level.mirror) {
        const m = level.mirror(hole.solution, hole.fixed);
        const inRange = m && level.free.every((c) => c.kind !== "slider" || (m.values[c.name] >= c.min && m.values[c.name] <= c.max));
        if (inRange) return `mirror setting ${JSON.stringify(m.values)} is in range`;
      }
      const dry = unreachableWater(level, hole);
      if (dry) return dry;
      const sweep = collisionSweep(level, hole, seed < FULL_SEEDS);
      if (sweep) return sweep;
      if (level.hazards?.some((h) => h.kind === "tree" && h.near === "path")) {
        const [t, n] = touchRate(level, hole, seed);
        st.touches += t;
        st.swings += n;
      }
      return null;
    },
  };
}

/**
 * Every water hazard must be reachable: some grid setting's t = 1 landing falls inside it,
 * or its penalty can never happen. (Independent of the generator's own waterReachable.)
 */
export function unreachableWater(level: Level, hole: FlightHole): string | null {
  const water = hole.hazards.filter((h) => h.kind === "water");
  if (water.length === 0) return null;
  const run = compiledOf(level);
  const env = { ...hole.fixed, t: 1 };
  const left = new Set(water);
  for (const s of settingsGrid(level.free)) {
    const p = run(s.values, s.fns, env);
    for (const w of left) if (w.kind === "water" && inPolygon(p, w.poly)) left.delete(w);
    if (left.size === 0) return null;
  }
  return `${left.size} water hazard(s) no grid setting can land in`;
}

const summary: Check = {
  name: "flight/~summary",
  run(seed) {
    if (seed !== 0) return null;
    const problems: string[] = [];
    for (const [name, st] of stats) {
      if (!st.runs) continue;
      const ms = st.genMs / st.runs;
      const rate = st.swings ? st.touches / st.swings : NaN;
      console.log(
        `    ${name.padEnd(10)} gen ${ms.toFixed(2).padStart(6)} ms${ms > SLOW_MS ? " (SLOW > 30 ms)" : ""}` +
          (st.swings ? `   first-swing hazard hits ${(100 * rate).toFixed(1)}%` : ""),
      );
      const range = TOUCH_RANGE[name];
      if (range && st.swings && (rate < range[0] || rate > range[1])) problems.push(`${name} hit rate ${(100 * rate).toFixed(1)}%`);
    }
    return problems.length ? problems.join("; ") : null;
  },
};

export const checks: Check[] = [...FLIGHT_LEVELS.map(templateCheck), summary];
