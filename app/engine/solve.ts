// Generic uniqueness: sweep every grid setting of a hole's two controls and check that
// only the solution's immediate neighbourhood lands near the pin. Extends levels.ts
// isUnique (which only checks function-choice levels) to slider-only levels. levels.ts
// isUnique / generateHole are deliberately untouched so classic and Daily holes keep
// their exact RNG path.

import { PLANE, type Control, type Settings, type Slider } from "../levels";
import type { FnEnv, FnName } from "../expr";
import type { Point } from "./types";

/** Hard cap on grid size; beyond this a sweep is too slow to run inside generation. */
export const GRID_CAP = 250_000;
/** Landings closer than this to the pin count as "exact" (the perfect setting). */
export const EXACT_TOL = 1e-9 * PLANE;

/** A slider's values on the same min + i*step grid (rounded to 1/1000) that nudge() snaps to. */
export function gridOf(s: Slider): number[] {
  const n = Math.round((s.max - s.min) / s.step);
  return Array.from({ length: n + 1 }, (_, i) => Math.round((s.min + i * s.step) * 1000) / 1000);
}

/** Number of grid settings for these controls (product of slider grids and fn options). */
export function gridSize(controls: readonly Control[]): number {
  let n = 1;
  for (const c of controls) n *= c.kind === "fn" ? c.options.length : Math.round((c.max - c.min) / c.step) + 1;
  return n;
}

const gridCache = new WeakMap<readonly Control[], Settings[]>();

/**
 * Every grid setting: the slider grids times the FnChoice options. Throws beyond GRID_CAP.
 * The result is cached per controls array and shared: treat it as read-only.
 */
export function settingsGrid(controls: readonly Control[]): Settings[] {
  const hit = gridCache.get(controls);
  if (hit) return hit;
  const size = gridSize(controls);
  if (size > GRID_CAP) throw new Error(`Control grid has ${size} settings (cap ${GRID_CAP})`);
  let out: Settings[] = [{ values: {}, fns: {} }];
  for (const c of controls) {
    if (c.kind === "fn") {
      const opts: FnName[] = c.options;
      out = out.flatMap((s) => opts.map((o) => ({ values: s.values, fns: { ...s.fns, [c.name]: o } as FnEnv })));
    } else {
      const g = gridOf(c);
      out = out.flatMap((s) => g.map((v) => ({ values: { ...s.values, [c.name]: v }, fns: s.fns })));
    }
  }
  gridCache.set(controls, out);
  return out;
}

export type UniqueOpts = {
  /** Stop at the first rival (default false: collect them all). */
  earlyExit?: boolean;
  /** "Near the pin" radius as a multiple of the cup radius (default 1.6). */
  nearFactor?: number;
  /** Box around the solution that may land near, as a fraction of each slider's range (default 0.06). */
  neighbourhood?: number;
  /**
   * Also allow near settings connected to the solution on the grid (same fn choices,
   * one slider notch at a time, every step landing near). Default true. Without it the
   * rule is the strict 6% box, which a wide cup on a coarse translation (Tee Off) fails
   * even though it is well-posed; with it, only a disconnected second basin (a mirror
   * image, another club, the far side of an asymptote) is a rival.
   */
  connected?: boolean;
};

export type UniqueResult = {
  ok: boolean;
  /** Grid settings that land near the pin but are not part of the solution's basin. */
  rivals: Settings[];
  /** How many grid settings land exactly on the pin (must be 1). */
  exact: number;
};

/**
 * Rule: every grid setting landing within nearFactor·radius of the target must use the
 * solution's fn choices and lie within `neighbourhood` of each slider's range of the
 * solution, or (with `connected`) be reachable from the solution through near settings
 * by single slider notches. Exactly one grid setting may land within EXACT_TOL of the
 * target. A null or non-finite landing counts as lost (never a rival).
 */
export function verifyUnique(
  landing: (s: Settings) => Point | null,
  controls: readonly Control[],
  solution: Settings,
  target: Point,
  radius: number,
  opts: UniqueOpts = {},
): UniqueResult {
  const near = radius * (opts.nearFactor ?? 1.6);
  const frac = opts.neighbourhood ?? 0.06;
  const connected = opts.connected ?? true;
  const grid = settingsGrid(controls);
  const sameClub = (s: Settings) => controls.every((c) => c.kind !== "fn" || s.fns[c.name] === solution.fns[c.name]);
  const inBox = (s: Settings) =>
    controls.every((c) => c.kind !== "slider" || Math.abs(s.values[c.name] - solution.values[c.name]) <= (c.max - c.min) * frac);

  // Pass 1: which grid settings land near (1) or exactly (2) on the pin.
  const flag = new Uint8Array(grid.length);
  let exact = 0;
  const rivals: Settings[] = [];
  for (let i = 0; i < grid.length; i++) {
    const p = landing(grid[i]);
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const d = Math.hypot(p.x - target.x, p.y - target.y);
    if (d >= near) continue;
    flag[i] = 1;
    if (d <= EXACT_TOL) exact++;
    if (!connected && !(sameClub(grid[i]) && inBox(grid[i]))) {
      rivals.push(grid[i]);
      if (opts.earlyExit) return { ok: false, rivals, exact };
    }
  }
  if (!connected) return { ok: rivals.length === 0 && exact === 1, rivals, exact };

  // Pass 2: flood-fill the solution's basin. settingsGrid is mixed-radix with the last
  // control varying fastest, so a slider notch is a stride in the flat index.
  const dims = controls.map((c) => (c.kind === "fn" ? c.options.length : Math.round((c.max - c.min) / c.step) + 1));
  const strides = dims.map((_, k) => dims.slice(k + 1).reduce((a, b) => a * b, 1));
  let start = 0;
  controls.forEach((c, k) => {
    const idx = c.kind === "fn"
      ? c.options.indexOf(solution.fns[c.name])
      : Math.round((solution.values[c.name] - c.min) / c.step);
    start += Math.max(0, Math.min(dims[k] - 1, idx)) * strides[k];
  });
  const basin = new Uint8Array(grid.length);
  if (flag[start]) {
    const stack = [start];
    basin[start] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      controls.forEach((c, k) => {
        if (c.kind === "fn") return;
        const pos = Math.floor(i / strides[k]) % dims[k];
        for (const dir of [-1, 1]) {
          if (pos + dir < 0 || pos + dir >= dims[k]) continue;
          const j = i + dir * strides[k];
          if (flag[j] && !basin[j]) {
            basin[j] = 1;
            stack.push(j);
          }
        }
      });
    }
  }
  for (let i = 0; i < grid.length; i++) {
    if (!flag[i] || basin[i] || (sameClub(grid[i]) && inBox(grid[i]))) continue;
    rivals.push(grid[i]);
    if (opts.earlyExit) break;
  }
  return { ok: rivals.length === 0 && exact === 1, rivals, exact };
}
