// Boss-hole checks (loaded by scripts/verify.ts): The Pendulum, Mirror Quarry and Bag Check.
// For every seed and boss:
// - generateFlightHole succeeds, with the Bag constants pinned to a seed-chosen Bag value
//   (cycling through every combination of BAG values), or unpinned on every fifth seed;
// - the solution path is clear with the required clearances and resolves "in"; the masked
//   formulas hide every hidden constant; every water hazard is reachable;
// - the independent collision sweep (checks/flight collisionSweep) passes: only the
//   solution's basin sinks, exactly one setting dead centre;
// - Mirror Quarry: the declared mirror setting is outside the control ranges;
// - The Pendulum: all MAX_SHOTS pins exist, each is the 40° rotation of the one before
//   (within PIN_SNAP), exactly one grid setting lands dead centre on it, that setting's
//   path keeps every clearance, and the full collision sweep passes against that pin.
// The first FULL_SEEDS seed(s) trace every grid setting's flight (not only those in the cup).
//
// Only types are imported from ../verify (a runtime import would deadlock; see verify.ts).

import type { Check } from "../verify";
import { mulberry32, type Level, type Settings } from "../../app/levels";
import type { Env } from "../../app/expr";
import { MAX_SHOTS } from "../../app/types";
import { BOSS_LEVELS, MIRROR_QUARRY, PENDULUM, type BossLevel } from "../../app/holes/bosses";
import { generateFlightHole, hazardClearance, type FlightHole } from "../../app/engine/generate";
import { compiledOf, samplePath } from "../../app/engine/flight";
import { resolveFlight } from "../../app/engine/hazards";
import { PIN_SNAP, rotatePoint } from "../../app/engine/pins";
import { EXACT_TOL, settingsGrid } from "../../app/engine/solve";
import { BAG, type BagKey } from "../../app/run/bag";
import { checkMasking, collisionSweep, unreachableWater } from "./flight";

const FULL_SEEDS = 1;

/** A Bag pin for this seed: every combination of the level's bag values, in turn. */
function pinnedFor(level: Level, seed: number): Env | undefined {
  if (seed % 5 === 4) return undefined;
  const n = seed - Math.floor(seed / 5);
  const out: Env = {};
  let div = 1;
  for (const [local, key] of Object.entries(level.bag ?? {})) {
    const pool = BAG[key as BagKey];
    out[local] = pool[Math.floor(n / div) % pool.length];
    div *= pool.length;
  }
  return out;
}

/** Every grid setting's t = 1 landing on the hole's revealed formulas, in settingsGrid order. */
function landings(level: Level, hole: FlightHole) {
  const grid = settingsGrid(level.free);
  const run = compiledOf(hole);
  const one = { t: 1 };
  const xs = new Float64Array(grid.length);
  const ys = new Float64Array(grid.length);
  grid.forEach((s, i) => {
    const q = run(s.values, s.fns, one);
    xs[i] = q.x;
    ys[i] = q.y;
  });
  return { grid, xs, ys };
}

/** The single grid setting that lands within EXACT_TOL of p, or why there isn't one. */
function exactSetting(L: ReturnType<typeof landings>, p: { x: number; y: number }): Settings | string {
  let found = -1;
  let count = 0;
  for (let i = 0; i < L.grid.length; i++) {
    if (Math.hypot(L.xs[i] - p.x, L.ys[i] - p.y) <= EXACT_TOL) {
      count++;
      found = i;
    }
  }
  return count === 1 ? L.grid[found] : `${count} grid settings land dead centre`;
}

function checkPins(level: Level, hole: FlightHole, full: boolean): string | null {
  const pins = hole.pins;
  if (!pins || pins.length !== MAX_SHOTS) return `expected ${MAX_SHOTS} pins, got ${pins?.length ?? 0}`;
  if (pins[0].x !== hole.target.x || pins[0].y !== hole.target.y) return "pins[0] is not the target";
  const deg = level.pin?.kind === "rotate" ? level.pin.deg : NaN;
  const L = landings(level, hole);
  for (let k = 0; k < pins.length; k++) {
    const p = pins[k];
    if (k > 0) {
      const q = rotatePoint(pins[k - 1], deg);
      if (!(Math.hypot(q.x - p.x, q.y - p.y) <= PIN_SNAP)) return `pin ${k} is not the rotated pin ${k - 1}`;
    }
    const s = exactSetting(L, p);
    if (typeof s === "string") return `pin ${k}: ${s}`;
    const path = samplePath(hole, s, {}, { flight: true });
    const clear = hazardClearance(hole.hazards, path, p, level.radius);
    if (clear) return `pin ${k} clearance: ${clear}`;
    if (resolveFlight(path, hole.hazards, p, level.radius).status !== "in") return `pin ${k}: its perfect setting does not sink`;
    const sweep = collisionSweep(level, { ...hole, target: p, solution: s }, full);
    if (sweep) return `pin ${k}: ${sweep}`;
  }
  return null;
}

function bossCheck(level: BossLevel): Check {
  return {
    name: `boss/${level.name}`,
    run(seed) {
      let hole: FlightHole;
      try {
        const pinned = pinnedFor(level, seed);
        hole = generateFlightHole(level, mulberry32(seed), pinned ? { pinned } : {});
        if (pinned && Object.entries(pinned).some(([k, v]) => hole.fixed[k] !== v)) return "pinned bag value was re-rolled";
      } catch (e) {
        return `generation failed: ${(e as Error).message}`;
      }
      const full = seed < FULL_SEEDS;
      const solPath = samplePath(hole, hole.solution, {}, { flight: true });
      const clear = hazardClearance(hole.hazards, solPath, hole.target, level.radius);
      if (clear) return `clearance: ${clear}`;
      if (resolveFlight(solPath, hole.hazards, hole.target, level.radius).status !== "in") return "solution does not sink";
      if ((level.hazards?.length ?? 0) !== hole.hazards.length) return "missing hazards";
      const masked = checkMasking(level, hole);
      if (masked) return masked;
      const dry = unreachableWater(level, hole);
      if (dry) return dry;
      if (level === MIRROR_QUARRY) {
        const m = level.mirror?.(hole.solution, hole.fixed);
        if (!m) return "no mirror setting";
        const inRange = level.free.every((c) => c.kind !== "slider" || (m.values[c.name] >= c.min && m.values[c.name] <= c.max));
        if (inRange) return `mirror setting ${JSON.stringify(m.values)} is in range`;
      }
      if (level === PENDULUM) return checkPins(level, hole, full);
      return collisionSweep(level, hole, full);
    },
  };
}

export const checks: Check[] = BOSS_LEVELS.map(bossCheck);
