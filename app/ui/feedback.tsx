"use client";

import { type Level, type Settings } from "../levels";
import { type Point } from "../types";
import type { FlightShot } from "../engine/types";
import { fmt } from "./format";

/** A near miss within this many hole radii plays the rim (lip-out) sound. */
export const LIP_FACTOR = 1.5;
/** The drawn green's radius, in hole radii. */
export const GREEN_FACTOR = 2.6;

/* ---------------- Hot/cold landing feedback ---------------- */

export type HotColdTier = "in" | "lost" | "ob" | "lip" | "close" | "warmer" | "colder" | "far" | "blocked" | "water";

export const HOT = "#34d399";
export const WARM = "#fbbf24";
export const COOL = "#7dd3fc";
export const COLD = "#fb7185";

export const TIER_STYLE: Record<HotColdTier, { color: string; text: string }> = {
  in: { color: HOT, text: "" },
  lost: { color: "#c4b5fd", text: "Vanished!" },
  ob: { color: COLD, text: "OB!" },
  lip: { color: HOT, text: "Lipped out!" },
  close: { color: HOT, text: "So close!" },
  warmer: { color: WARM, text: "Warmer" },
  colder: { color: COOL, text: "Colder" },
  far: { color: COLD, text: "Off the green" },
  // Flight holes: neutral, since a contact is a clue rather than a miss.
  blocked: { color: "#a1a1aa", text: "Stopped by a tree" },
  water: { color: "#67e8f9", text: "Splash! +1" },
};

/** Ignore distance changes smaller than this when calling a swing warmer or colder. */
export const DELTA_EPS = 0.05;

/** A blocked shot never landed, so it has no distance to the pin (its rest is a contact point). */
export function distToPin(s: FlightShot, target: Point): number | null {
  return s.status === "lost" || s.status === "blocked" ? null : Math.hypot(s.landing.x - target.x, s.landing.y - target.y);
}

/**
 * How the latest swing did, in distance to the pin only (never a direction in control
 * space). `prevDist` is from the most recent earlier swing that actually landed.
 */
export function hotCold(shots: FlightShot[], target: Point, radius: number) {
  const last = shots[shots.length - 1];
  if (!last) return null;
  const dist = distToPin(last, target);
  let prevDist: number | null = null;
  for (let i = shots.length - 2; i >= 0 && prevDist === null; i--) prevDist = distToPin(shots[i], target);
  let tier: HotColdTier;
  if (last.status === "in") tier = "in";
  else if (last.status === "blocked") tier = "blocked";
  else if (last.status === "lost" || dist === null) tier = "lost";
  else if (last.status === "ob") tier = "ob";
  else if (last.status === "water") tier = "water";
  else if (dist < LIP_FACTOR * radius) tier = "lip";
  else if (dist < GREEN_FACTOR * radius) tier = "close";
  else if (prevDist !== null && dist < prevDist - DELTA_EPS) tier = "warmer";
  else if (prevDist !== null && dist > prevDist + DELTA_EPS) tier = "colder";
  else tier = "far";
  const delta = dist !== null && prevDist !== null ? dist - prevDist : null;
  const style = TIER_STYLE[tier];
  const text = tier === "blocked" && last.contact?.kind === "wall" ? "Stopped by a wall" : style.text;
  return { last, dist, prevDist, delta, tier, color: style.color, text };
}

/** A signed number to `digits` decimals, always with an explicit sign (e.g. +3.0, −1.5). */
export function signed(n: number, digits = 1) {
  const r = Math.round(n * 10 ** digits) / 10 ** digits;
  if (r === 0) return (0).toFixed(digits);
  return `${r > 0 ? "+" : "−"}${Math.abs(r).toFixed(digits)}`;
}

/** What changed between two swings' controls, e.g. "a +2" or "f sin→cos". */
export function controlChanges(level: Level, a: Settings, b: Settings) {
  const out: { name: string; text: string; fn: boolean }[] = [];
  for (const c of level.free) {
    if (c.kind === "fn") {
      if (a.fns[c.name] !== b.fns[c.name]) out.push({ name: c.name, text: `${a.fns[c.name]}→${b.fns[c.name]}`, fn: true });
    } else {
      const d = b.values[c.name] - a.values[c.name];
      if (Math.abs(d) > 1e-9) out.push({ name: c.name, text: `${d > 0 ? "+" : "−"}${fmt(Math.abs(d))}`, fn: false });
    }
  }
  return out;
}

/** The dimmer second line of a Swings entry: what changed since the previous swing, and how the landing moved. */
export function SwingDelta({ level, prev, cur }: { level: Level; prev: FlightShot; cur: FlightShot }) {
  const changes = controlChanges(level, prev.settings, cur.settings);
  const both = prev.status !== "lost" && cur.status !== "lost";
  const dx = cur.landing.x - prev.landing.x;
  const dy = cur.landing.y - prev.landing.y;
  const axis = (label: string, d: number) => (
    <span className={Math.abs(d) > DELTA_EPS ? "text-white/80" : undefined}>
      {label} {signed(d)}
    </span>
  );
  return (
    <span className="block pl-4 text-[11px] text-white/30">
      {changes.length === 0
        ? "same settings"
        : changes.map((c, k) => (
            <span key={c.name}>
              {k > 0 && ", "}
              <span className={c.fn ? "text-rose-300/80" : "text-sky-300/80"}>{c.name}</span> {c.text}
            </span>
          ))}
      {both && (
        <>
          {" ⇒ "}
          {axis("Δx", dx)} {axis("Δy", dy)}
        </>
      )}
    </span>
  );
}
