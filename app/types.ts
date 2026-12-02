import { type Level, type Settings } from "./levels";
import type { ShotStatus } from "./engine/types";

export const MAX_SHOTS = 10;
export const FLIGHT_MS = 900;

export type Point = { x: number; y: number };
export type Shot = { settings: Settings; landing: Point; status: "ok" | "in" | "ob" | "lost" };

export function initSettings(level: Level): Settings {
  const settings: Settings = { values: {}, fns: {} };
  for (const c of level.free) {
    if (c.kind === "fn") settings.fns[c.name] = c.options[0];
    else settings.values[c.name] = c.init ?? Math.min(c.max, Math.max(c.min, 0));
  }
  return settings;
}

/* ---------------- The x–y plane ---------------- */

/**
 * `lost`: the shot was undefined (e.g. a divide by zero), so the ball just fades away.
 * `settle`: ms of purely visual landing juice after the arc (hop, lip-out or cup drop);
 * 0 under reduced motion. `lip`: a near miss that curls around the rim.
 */
export type Flight = { from: Point; to: Point; lost: boolean; status: ShotStatus; lip: boolean; settle: number };

export function prefersReducedMotion() {
  try {
    return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function settleMs(status: ShotStatus, lip: boolean) {
  if (prefersReducedMotion() || status === "lost") return 0;
  if (status === "in") return 520;
  if (status === "water") return 480;
  return lip ? 400 : 220;
}

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const easeOut = (v: number) => 1 - Math.pow(1 - v, 2);
export const easeInOut = (v: number) => (v < 0.5 ? 2 * v * v : 1 - Math.pow(-2 * v + 2, 2) / 2);

export const PICKED_UP = MAX_SHOTS + 2;
