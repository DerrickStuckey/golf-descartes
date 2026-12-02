// Flight-hole generation. Mirrors levels.ts generateHole (which stays untouched for the
// classic and Daily holes), then adds a full-grid uniqueness sweep of the t = 1 landing
// map and hazard placement around the solution's own flight.
//
// Why hazards can't break "exactly one perfect setting": a tree or wall only ever turns a
// shot into "blocked", and water is at least radius + 0.4 from the cup, so hazards can only
// take sinking outcomes away. The solution's path is kept 0.3 clear of every hazard (swept
// segment distance), so the one perfect setting still sinks. scripts/checks/flight.ts
// re-checks this independently through resolveFlight. Water is only placed where some grid
// setting can land in it, so its penalty is a real risk rather than scenery.

import { evaluateDefs, varsOf, type Env } from "../expr";
import { PLANE, roundTo, substitute, type Hole, type Level, type Settings } from "../levels";
import { compiledOf, samplePath, TEE } from "./flight";
import { firstContact, hazardDist, inPolygon, pathClearance, type Hazard } from "./hazards";
import { generatePins } from "./pins";
import { settingsGrid, verifyUnique } from "./solve";
import type { Point } from "./types";

/**
 * A hazard to place around the solution. `near` picks the anchor:
 * - 'path': the solution's path at a t drawn from `along` (default [0.3, 0.7]);
 * - 'betweenTeeAndPin': the straight tee→pin line at a fraction drawn from `along`;
 * - 'beyondPin': past the pin, along the ball's final direction.
 * `offset` is the GAP from the anchor to the hazard's nearest edge, perpendicular to the
 * path / line (random side), or straight on for 'beyondPin'. `size` is a tree's radius, a
 * wall's length, or a water blob's radius.
 */
export type HazardRule = {
  kind: Hazard["kind"];
  near: "path" | "beyondPin" | "betweenTeeAndPin";
  along?: [number, number];
  offset: [number, number];
  size: [number, number];
};

/** A moving pin (boss holes): after each stroke the pin rotates `deg` degrees about the tee. */
export type PinRule = { kind: "rotate"; deg: number };

export type FlightHole = Hole & { hazards: Hazard[]; pins?: Point[] };

/** Everything a pin generator (engine/pins) needs to place later pins on this hole. */
export type PinContext = {
  level: Level;
  fixed: Env;
  solution: Settings;
  target: Point;
  hazards: Hazard[];
  rng: () => number;
};

export type FlightOpts = {
  /** Constants fixed from outside (the run's Bag), not rolled. Always hidden. */
  pinned?: Env;
  /** Labels for pinned constants (default `?<bagKey>` from level.bag, e.g. ?carry). */
  labels?: Record<string, string>;
  /**
   * Moving pins (level.pin): returns pins[0..n) (pins[0] = target) or null to re-roll.
   * Defaults to engine/pins generatePins for levels with a pin rule.
   */
  pins?: (ctx: PinContext) => Point[] | null;
  /** Attempt budget (default FLIGHT_ATTEMPTS). scripts/checks/tour.ts uses 1 to measure acceptance. */
  attempts?: number;
};

export const FLIGHT_ATTEMPTS = 500;
export const PLACE_TRIES = 20;
/** Clearance from every hazard to the solution's swept path. */
export const PATH_CLEARANCE = 0.3;
/** Extra clearance (beyond the cup radius) from every hazard to the pin. */
export const PIN_CLEARANCE = 0.4;
/** Clearance from every hazard to the tee. */
export const TEE_CLEARANCE = 0.8;

export class FlightGenerationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FlightGenerationError";
  }
}

const choose = <T,>(xs: readonly T[], rng: () => number) => xs[Math.floor(rng() * xs.length)];
const between = ([lo, hi]: readonly [number, number], rng: () => number) => lo + rng() * (hi - lo);

/** The t = 1 landing of a level for these fixed constants (compiled, cached per level). */
export function levelLanding(level: Level, fixed: Env, s: Settings): Point {
  return compiledOf(level)(s.values, s.fns, { ...fixed, t: 1 });
}

/** The same grid sweep generation runs: exactly one perfect setting on the landing map. */
export function flightUnique(level: Level, fixed: Env, solution: Settings, target: Point) {
  const run = compiledOf(level);
  const env = { ...fixed, t: 1 };
  return verifyUnique((s) => run(s.values, s.fns, env), level.free, solution, target, level.radius);
}

/** Position and unit normal / tangent of a path at parameter u ∈ [0, 1] (linear between samples). */
function pathFrame(path: Point[], u: number) {
  const n = path.length - 1;
  const i = Math.min(n - 1, Math.max(0, Math.floor(u * n)));
  const s = u * n - i;
  const a = path[i];
  const b = path[i + 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  return { p: { x: a.x + s * dx, y: a.y + s * dy }, tan: { x: dx / len, y: dy / len } };
}

function buildHazard(kind: Hazard["kind"], at: Point, dir: Point, gap: number, size: number, rng: () => number): Hazard {
  const c = { x: at.x + dir.x * (gap + (kind === "wall" ? 0 : size)), y: at.y + dir.y * (gap + (kind === "wall" ? 0 : size)) };
  if (kind === "tree") return { kind, c, r: size };
  if (kind === "wall") {
    // Parallel to the path: the wall runs along the flight, `gap` to one side.
    const tx = -dir.y;
    const ty = dir.x;
    return { kind, a: { x: c.x - (tx * size) / 2, y: c.y - (ty * size) / 2 }, b: { x: c.x + (tx * size) / 2, y: c.y + (ty * size) / 2 } };
  }
  // Water: an irregular 7-gon whose vertices sit at 0.75–1 of `size` (so its edge is ≤ size from c).
  const spin = rng() * 2 * Math.PI;
  const poly: Point[] = [];
  for (let k = 0; k < 7; k++) {
    const ang = spin + (2 * Math.PI * k) / 7;
    const rad = size * (0.75 + 0.25 * rng());
    poly.push({ x: c.x + rad * Math.cos(ang), y: c.y + rad * Math.sin(ang) });
  }
  return { kind, poly };
}

/**
 * One placement attempt of every rule around the solution's sampled path. Returns null if
 * a rule can't be anchored (e.g. a zero-length path segment). Validity is checked separately
 * by hazardClearance.
 */
export function placeHazards(rules: readonly HazardRule[], path: Point[], target: Point, rng: () => number): Hazard[] | null {
  const out: Hazard[] = [];
  for (const rule of rules) {
    const gap = between(rule.offset, rng);
    const size = between(rule.size, rng);
    let at: Point;
    let dir: Point;
    if (rule.near === "beyondPin") {
      const f = pathFrame(path, 1);
      if (!Number.isFinite(f.tan.x)) return null;
      at = target;
      dir = f.tan;
    } else {
      const u = between(rule.along ?? [0.3, 0.7], rng);
      const side = rng() < 0.5 ? -1 : 1;
      let tan: Point;
      if (rule.near === "path") {
        const f = pathFrame(path, u);
        at = f.p;
        tan = f.tan;
      } else {
        const len = Math.hypot(target.x - TEE.x, target.y - TEE.y);
        at = { x: TEE.x + u * (target.x - TEE.x), y: TEE.y + u * (target.y - TEE.y) };
        tan = { x: (target.x - TEE.x) / len, y: (target.y - TEE.y) / len };
      }
      if (!Number.isFinite(tan.x) || !Number.isFinite(tan.y)) return null;
      dir = { x: -tan.y * side, y: tan.x * side };
    }
    out.push(buildHazard(rule.kind, at, dir, gap, size, rng));
  }
  return out;
}

/**
 * Why a hazard layout is invalid for this solution path, or null if it is fine:
 * (i) the solution path touches nothing and stays PATH_CLEARANCE from every hazard (swept);
 * (ii) every hazard is at least radius + PIN_CLEARANCE from the pin;
 * (iii) the tee is TEE_CLEARANCE clear of every hazard;
 * plus every hazard's anchor point lies on the plane.
 */
export function hazardClearance(hazards: readonly Hazard[], path: Point[], target: Point, radius: number): string | null {
  if (firstContact(path, hazards)) return "solution path is blocked";
  for (const h of hazards) {
    const c = h.kind === "tree" ? h.c : h.kind === "wall" ? h.a : h.poly[0];
    const ends = h.kind === "wall" ? [h.a, h.b] : [c];
    if (ends.some((p) => Math.abs(p.x) > PLANE - 0.3 || Math.abs(p.y) > PLANE - 0.3)) return `${h.kind} off the plane`;
    if (pathClearance(path, h) < PATH_CLEARANCE) return `${h.kind} within ${PATH_CLEARANCE} of the solution path`;
    if (hazardDist(target, h) < radius + PIN_CLEARANCE) return `${h.kind} too close to the pin`;
    if (hazardDist(TEE, h) < TEE_CLEARANCE) return `${h.kind} too close to the tee`;
  }
  return null;
}

/** Every grid setting's t = 1 landing (non-finite ones dropped), for waterReachable. */
export function gridLandings(level: Level, fixed: Env): Point[] {
  const run = compiledOf(level);
  const env = { ...fixed, t: 1 };
  const out: Point[] = [];
  for (const s of settingsGrid(level.free)) {
    const p = run(s.values, s.fns, env);
    if (Number.isFinite(p.x) && Number.isFinite(p.y)) out.push(p);
  }
  return out;
}

/**
 * Whether every water hazard can actually be reached: one of the grid landings (see
 * gridLandings) falls inside it. Otherwise the water is scenery and its penalty can never happen.
 */
export function waterReachable(hazards: readonly Hazard[], landings: readonly Point[]): boolean {
  for (const h of hazards) {
    if (h.kind !== "water") continue;
    const xs = h.poly.map((p) => p.x);
    const ys = h.poly.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const hit = landings.some((p) => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1 && inPolygon(p, h.poly));
    if (!hit) return false;
  }
  return true;
}

/**
 * Pick the hidden constants exactly as levels.ts chooseHidden does (same RNG use when
 * nothing is pinned), except that pinned (Bag) constants are always hidden, are preferred
 * when an equation contains one, and carry their own stable labels.
 */
function chooseHidden(level: Level, fixed: Env, pinned: Env, labels: Record<string, string>, rng: () => number) {
  const isPinned = (n: string) => n in pinned;
  const hidden: string[] = level.hide ? [...level.hide] : [];
  for (const eq of level.hide ? [] : [...level.defs.map((d) => d.expr), level.x, level.y]) {
    const names = [...varsOf(eq)].filter((n) => n in fixed);
    if (names.length === 0 || names.some((n) => hidden.includes(n))) continue;
    hidden.push(names.find(isPinned) ?? choose(names, rng));
  }
  for (const n of Object.keys(pinned)) if (n in fixed && !hidden.includes(n)) hidden.push(n);
  const labelOf = (n: string) => (isPinned(n) ? labels[n] ?? (level.bag?.[n] ? `?${level.bag[n]}` : undefined) : undefined);
  const numbered = hidden.filter((n) => !labelOf(n));
  const subs = "₁₂₃₄₅₆₇₈₉";
  return hidden.map((name) => {
    const i = numbered.indexOf(name);
    const label = labelOf(name) ?? (numbered.length === 1 ? "?" : `?${subs[i]}`);
    return { name, label, value: fixed[name] };
  });
}

/**
 * Generate a flight hole. RNG order: fixed constants (Object.entries order, pinned ones
 * skipped), the solution (control order), hazards, pins, hidden-constant choice.
 */
export function generateFlightHole(level: Level, rng: () => number = Math.random, opts: FlightOpts = {}): FlightHole {
  const pinned = opts.pinned ?? {};
  const makePins = opts.pins ?? generatePins;
  for (let attempt = 0; attempt < (opts.attempts ?? FLIGHT_ATTEMPTS); attempt++) {
    const fixed: Env = {};
    for (const [name, choices] of Object.entries(level.fixed)) fixed[name] = name in pinned ? pinned[name] : choose(choices, rng);
    for (const [name, value] of Object.entries(pinned)) fixed[name] = value;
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
    const target = levelLanding(level, fixed, solution);
    const { x, y } = target;
    const onGreen = Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= PLANE - 1.5 && Math.abs(y) <= PLANE - 1.5;
    const awayFromTee = Math.hypot(x, y) >= 2.5;
    if (!onGreen || !awayFromTee) continue;
    const env = evaluateDefs(level.defs, { ...fixed, t: 1, ...solution.values }, solution.fns);
    if (level.accept && !level.accept(env, x, y)) continue;
    if (!flightUnique(level, fixed, solution, target).ok) continue;

    const path = samplePath(level, solution, fixed, { flight: true });
    let hazards: Hazard[] | null = [];
    if (level.hazards?.length) {
      hazards = null;
      let landings: Point[] | undefined;
      for (let k = 0; k < PLACE_TRIES && !hazards; k++) {
        const h = placeHazards(level.hazards, path, target, rng);
        if (!h || hazardClearance(h, path, target, level.radius) !== null) continue;
        if (h.some((z) => z.kind === "water") && !waterReachable(h, (landings ??= gridLandings(level, fixed)))) continue;
        hazards = h;
      }
      if (!hazards) continue;
    }

    let pins: Point[] | undefined;
    if (level.pin) {
      const p = makePins({ level, fixed, solution, target, hazards, rng });
      if (!p) continue;
      pins = p;
    }

    const hidden = chooseHidden(level, fixed, pinned, opts.labels ?? {}, rng);
    const labels = Object.fromEntries(hidden.map((h) => [h.name, h.label]));
    const formulas = (hiding: { mask?: Record<string, string>; reveal?: Record<string, string> }) => ({
      defs: level.defs.map((d) => ({ name: d.name, expr: substitute(d.expr, fixed, hiding) })),
      x: substitute(level.x, fixed, hiding),
      y: substitute(level.y, fixed, hiding),
    });
    return {
      level,
      fixed,
      solution,
      ...formulas({ reveal: labels }),
      masked: formulas({ mask: labels }),
      hidden,
      target,
      hazards,
      ...(pins ? { pins } : {}),
    };
  }
  throw new FlightGenerationError(`Could not generate a playable flight hole for "${level.name}"`);
}

/**
 * The hole's formulas with t = 1 substituted: a classic-shaped Hole whose computeShot /
 * exploreCurve give the landing map (explore mode on flight holes).
 */
export function landingHole(hole: FlightHole): FlightHole {
  const one = { t: 1 };
  return {
    ...hole,
    defs: hole.defs.map((d) => ({ name: d.name, expr: substitute(d.expr, one) })),
    x: substitute(hole.x, one),
    y: substitute(hole.y, one),
  };
}
