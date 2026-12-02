// Flight sampling: a flight hole's formulas are a parametric curve (x(t), y(t)), t in [0, 1],
// and the ball lands at t = 1. Time is injected as env.t ONLY for levels flagged
// `flight: true`: classic Tilted Green has a hidden constant named `t`.

import type { Env, Expr } from "../expr";
import type { Settings } from "../levels";
import { compileFormulas, type CompiledFormulas } from "./compile";
import type { Point } from "./types";

export const FLIGHT_SAMPLES = 48;
export const TEE: Point = { x: 0, y: 0 };

export type FormulaSet = { defs: { name: string; expr: Expr }[]; x: Expr; y: Expr };

const cache = new WeakMap<FormulaSet, CompiledFormulas>();

/** Compiled form of a formula set, cached per object (holes keep their formulas immutable). */
export function compiledOf(f: FormulaSet): CompiledFormulas {
  let c = cache.get(f);
  if (!c) cache.set(f, (c = compileFormulas(f.defs, f.x, f.y)));
  return c;
}

export type PathOpts = {
  /** The level's `flight` flag. Without it the path is the straight arc [from, landing]. */
  flight?: boolean;
  /** Start of a straight (non-flight) path; defaults to the tee. */
  from?: Point;
};

/**
 * The ball's path. Flight holes: FLIGHT_SAMPLES + 1 points at t_i = i / FLIGHT_SAMPLES,
 * so path[FLIGHT_SAMPLES] is evaluated at exactly t = 1 (the landing). Non-flight holes:
 * [from, landing], with no t in the environment.
 */
export function samplePath(f: FormulaSet, settings: Settings, extraEnv: Env = {}, opts: PathOpts = {}): Point[] {
  const run = compiledOf(f);
  if (!opts.flight) return [opts.from ?? TEE, run(settings.values, settings.fns, extraEnv)];
  const env: Env = { ...extraEnv };
  const path: Point[] = new Array(FLIGHT_SAMPLES + 1);
  for (let i = 0; i <= FLIGHT_SAMPLES; i++) {
    env.t = i / FLIGHT_SAMPLES;
    path[i] = run(settings.values, settings.fns, env);
  }
  return path;
}

/** Landing only (t = 1 for flight holes): cheaper than samplePath for uniqueness sweeps. */
export function landingOf(f: FormulaSet, settings: Settings, extraEnv: Env = {}, opts: PathOpts = {}): Point {
  const run = compiledOf(f);
  return run(settings.values, settings.fns, opts.flight ? { ...extraEnv, t: 1 } : extraEnv);
}

/** The landing of a sampled path. */
export const landing = (path: Point[]): Point => path[path.length - 1];
