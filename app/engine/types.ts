// Shared engine types. Plain type declarations only (no enums / namespaces), so the
// files run under `node --experimental-strip-types` as well as in the Next bundle.

import type { Settings } from "../levels";

export type Point = { x: number; y: number };

/** Every status a shot can end in. Classic holes only ever produce the first four. */
export type ShotStatus = "ok" | "in" | "ob" | "lost" | "blocked" | "water";

export type HazardKind = "tree" | "wall" | "water";

/** Where a flight stopped on a hazard: a point on the ball's own curve, with its t. */
export type Contact = { at: Point; t: number; kind: HazardKind };

/**
 * A shot on a flight hole. The classic UI Shot ({settings, landing, status} with
 * status "ok" | "in" | "ob" | "lost") is assignable to this, so it stays a subtype.
 */
export type FlightShot = {
  settings: Settings;
  landing: Point;
  status: ShotStatus;
  /** Sampled flight (FLIGHT_SAMPLES + 1 points), or [from, to] for a straight arc. */
  path?: Point[];
  contact?: Contact;
  /** Penalty strokes added by this shot (1 for water). */
  penalty?: number;
};
