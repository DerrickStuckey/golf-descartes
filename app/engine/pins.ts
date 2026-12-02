// Moving pins (boss holes, e.g. The Pendulum). After every stroke the pin rotates about
// the tee by the level's PinRule, then snaps to the landing of the nearest grid setting,
// so every pin is hit dead centre by exactly one grid setting of the controls.
//
// Every pin is held to the same bar as the hole's first pin: on the green, away from the
// tee, the level's accept, the full-grid uniqueness sweep, and the hazard clearances (its
// own perfect path is clear of every hazard by PATH_CLEARANCE, every hazard is
// radius + PIN_CLEARANCE from it). Hazards stay where they are for the whole hole. If any
// pin fails, the whole hole re-rolls (generateFlightHole treats null as a rejection).
//
// Plain TS only (runs under node --experimental-strip-types).

import { evaluateDefs, type Env } from "../expr";
import { PLANE, type Level, type Settings } from "../levels";
import { MAX_SHOTS } from "../types";
import { compiledOf, samplePath } from "./flight";
import { hazardClearance, type PinContext } from "./generate";
import type { Hazard } from "./hazards";
import { settingsGrid, verifyUnique } from "./solve";
import type { Point } from "./types";

/** A rotated pin must have a grid setting landing within this of it. */
export const PIN_SNAP = 0.15;

export type PinPlan = {
  /** pins[k] is the target for stroke k (pins[0] is the hole's own target). */
  pins: Point[];
  /** settings[k] is the one grid setting that lands dead centre on pins[k]. */
  settings: Settings[];
};

/** Rotate p about the tee (origin) by `deg` degrees. */
export function rotatePoint(p: Point, deg: number): Point {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return { x: c * p.x - s * p.y, y: s * p.x + c * p.y };
}

/**
 * The cheap per-pin checks (no grid sweep): on the green, away from the tee, the level's
 * accept, and the hazard clearances of the pin's own perfect path. Null if fine.
 */
function pinLocalProblem(level: Level, fixed: Env, hazards: readonly Hazard[], s: Settings, target: Point): string | null {
  const { x, y } = target;
  if (!(Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= PLANE - 1.5 && Math.abs(y) <= PLANE - 1.5)) return "off the green";
  if (Math.hypot(x, y) < 2.5) return "too close to the tee";
  const env = evaluateDefs(level.defs, { ...fixed, t: 1, ...s.values }, s.fns);
  if (level.accept && !level.accept(env, x, y)) return "rejected by accept";
  return hazardClearance(hazards, samplePath(level, s, fixed, { flight: true }), target, level.radius);
}

/**
 * Why the pin `target` (perfect setting `s`) is not acceptable for this hole, or null:
 * the checks of pinLocalProblem plus the full-grid uniqueness sweep.
 * `landing` is the t = 1 landing map (default: the compiled level formulas).
 */
export function pinProblem(
  level: Level,
  fixed: Env,
  hazards: readonly Hazard[],
  s: Settings,
  target: Point,
  landing?: (q: Settings) => Point,
): string | null {
  const local = pinLocalProblem(level, fixed, hazards, s, target);
  if (local) return local;
  if (!landing) {
    const run = compiledOf(level);
    const e = { ...fixed, t: 1 };
    landing = (q) => run(q.values, q.fns, e);
  }
  return verifyUnique(landing, level.free, s, target, level.radius, { earlyExit: true }).ok ? null : "not unique";
}

/**
 * The full pin plan for a hole with a rotating pin, or null if some pin fails (re-roll).
 * Only levels with `pin: {kind: "rotate"}` are supported. The cheap checks run for every
 * pin first, so most rejected holes never pay for a uniqueness sweep.
 */
export function planPins(ctx: PinContext, n: number = MAX_SHOTS): PinPlan | null {
  const { level, fixed, solution, target, hazards } = ctx;
  const rule = level.pin;
  if (!rule || rule.kind !== "rotate") return null;
  const grid = settingsGrid(level.free);
  const run = compiledOf(level);
  const env = { ...fixed, t: 1 };
  const xs = new Float64Array(grid.length);
  const ys = new Float64Array(grid.length);
  for (let i = 0; i < grid.length; i++) {
    const p = run(grid[i].values, grid[i].fns, env);
    xs[i] = p.x;
    ys[i] = p.y;
  }
  const pins: Point[] = [target];
  const settings: Settings[] = [solution];
  for (let k = 1; k < n; k++) {
    const q = rotatePoint(pins[k - 1], rule.deg);
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < grid.length; i++) {
      const dx = xs[i] - q.x;
      const dy = ys[i] - q.y;
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best < 0 || !(Math.sqrt(bestD) <= PIN_SNAP)) return null;
    const s = grid[best];
    const p = { x: xs[best], y: ys[best] };
    if (pinLocalProblem(level, fixed, hazards, s, p)) return null;
    pins.push(p);
    settings.push({ values: { ...s.values }, fns: { ...s.fns } });
  }
  // verifyUnique walks the shared settingsGrid array, so a landing is a lookup by object.
  const index = new Map(grid.map((g, i) => [g, i]));
  const landing = (q: Settings): Point => {
    const i = index.get(q);
    return i === undefined ? run(q.values, q.fns, env) : { x: xs[i], y: ys[i] };
  };
  for (let k = 1; k < n; k++) {
    if (!verifyUnique(landing, level.free, settings[k], pins[k], level.radius, { earlyExit: true }).ok) return null;
  }
  return { pins, settings };
}

/**
 * generateFlightHole's `opts.pins` hook (and its default for levels with a `pin` rule):
 * pins[0..n), with pins[0] = the hole's target, or null to re-roll the hole.
 */
export function generatePins(ctx: PinContext, n: number = MAX_SHOTS): Point[] | null {
  return planPins(ctx, n)?.pins ?? null;
}

/** The text rule shown on a moving-pin hole. */
export function pinRuleText(level: Level): string | null {
  const rule = level.pin;
  if (!rule) return null;
  return `The pin swings ${rule.deg}° anticlockwise around the tee after each stroke.`;
}

/** Which pin stroke `k` (0-based) aims at; past the last pin it stays on the last one. */
export const pinFor = (pins: readonly Point[], k: number): Point => pins[Math.max(0, Math.min(pins.length - 1, k))];
