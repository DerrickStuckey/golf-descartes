// Hazard geometry. Hazards only ever take sinking outcomes away: trees and walls stop
// the ball at a point on its own curve (a clue, shown with its t), water is checked
// only at the landing point (the ball flies over it) and costs a penalty stroke.

import { PLANE } from "../levels";
import type { Point, ShotStatus } from "./types";

export type Hazard =
  | { kind: "tree"; c: Point; r: number }
  | { kind: "wall"; a: Point; b: Point }
  | { kind: "water"; poly: Point[] };

const finite = (p: Point) => Number.isFinite(p.x) && Number.isFinite(p.y);

/** Distance from p to the segment ab. */
export function pointSegDist(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const s = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + s * dx), p.y - (a.y + s * dy));
}

/** Even-odd point-in-polygon test. */
export function inPolygon(p: Point, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Signed distance to a polygon's boundary: negative inside, positive outside. */
export function polySdf(p: Point, poly: Point[]): number {
  let d = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) d = Math.min(d, pointSegDist(p, poly[j], poly[i]));
  return inPolygon(p, poly) ? -d : d;
}

/** Signed distance from p to a hazard's shape (negative inside a tree or water). */
export function hazardDist(p: Point, h: Hazard): number {
  switch (h.kind) {
    case "tree": return Math.hypot(p.x - h.c.x, p.y - h.c.y) - h.r;
    case "wall": return pointSegDist(p, h.a, h.b);
    case "water": return polySdf(p, h.poly);
  }
}

/** Minimum distance between segments p0p1 and q0q1 (0 if they cross). */
export function segSegDist(p0: Point, p1: Point, q0: Point, q1: Point): number {
  if (segSegHit(p0, p1, q0, q1) !== null) return 0;
  return Math.min(pointSegDist(p0, q0, q1), pointSegDist(p1, q0, q1), pointSegDist(q0, p0, p1), pointSegDist(q1, p0, p1));
}

/** Distance from the swept segment p0p1 to a hazard's shape (negative if it starts inside). */
export function segHazardDist(p0: Point, p1: Point, h: Hazard): number {
  switch (h.kind) {
    case "tree": return pointSegDist(h.c, p0, p1) - h.r;
    case "wall": return segSegDist(p0, p1, h.a, h.b);
    case "water": {
      let d = Infinity;
      const n = h.poly.length;
      for (let i = 0, j = n - 1; i < n; j = i++) d = Math.min(d, segSegDist(p0, p1, h.poly[j], h.poly[i]));
      return inPolygon(p0, h.poly) ? -d : d;
    }
  }
}

/** Smallest distance from any segment of a path to a hazard (the swept clearance). */
export function pathClearance(path: Point[], h: Hazard): number {
  let d = Infinity;
  if (path.length === 1 && finite(path[0])) return hazardDist(path[0], h);
  for (let i = 0; i + 1 < path.length; i++) {
    if (!finite(path[i]) || !finite(path[i + 1])) continue;
    d = Math.min(d, segHazardDist(path[i], path[i + 1], h));
  }
  return d;
}

/** Parameter s in [0, 1] where p0 + s(p1 - p0) first touches the disc (c, r), or null. */
export function segCircleHit(p0: Point, p1: Point, c: Point, r: number): number | null {
  const fx = p0.x - c.x;
  const fy = p0.y - c.y;
  const cc = fx * fx + fy * fy - r * r;
  if (cc <= 0) return 0; // starts inside or on the disc
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const a = dx * dx + dy * dy;
  if (a === 0) return null;
  const b = 2 * (fx * dx + fy * dy);
  const disc = b * b - 4 * a * cc;
  if (disc < 0) return null;
  const s = (-b - Math.sqrt(disc)) / (2 * a);
  return s >= 0 && s <= 1 ? s : null;
}

/** Parameter s in [0, 1] along p0p1 where it meets segment q0q1, or null (collinear overlap: first shared point). */
export function segSegHit(p0: Point, p1: Point, q0: Point, q1: Point): number | null {
  const rx = p1.x - p0.x;
  const ry = p1.y - p0.y;
  const sx = q1.x - q0.x;
  const sy = q1.y - q0.y;
  const denom = rx * sy - ry * sx;
  const qpx = q0.x - p0.x;
  const qpy = q0.y - p0.y;
  if (denom === 0) {
    if (qpx * ry - qpy * rx !== 0) return null; // parallel, not collinear
    const rr = rx * rx + ry * ry;
    if (rr === 0) return pointSegDist(p0, q0, q1) === 0 ? 0 : null;
    const t0 = (qpx * rx + qpy * ry) / rr;
    const t1 = t0 + (sx * rx + sy * ry) / rr;
    const lo = Math.max(0, Math.min(t0, t1));
    const hi = Math.min(1, Math.max(t0, t1));
    return lo <= hi ? lo : null;
  }
  const s = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;
  return s >= 0 && s <= 1 && u >= 0 && u <= 1 ? s : null;
}

export type HazardContact = { i: number; t: number; at: Point; hazard: Hazard };

/**
 * The first point where the path meets a tree or wall, interpolated exactly on the segment
 * between samples i and i + 1. t is on the path's own parameter: (i + s) / (path.length - 1),
 * so for a flight path it is the curve's t. Water is never a contact (the ball flies over).
 * Segments with a non-finite end are skipped.
 */
export function firstContact(path: Point[], hazards: readonly Hazard[]): HazardContact | null {
  const solid = hazards.filter((h) => h.kind !== "water");
  if (solid.length === 0 || path.length < 2) return null;
  const n = path.length - 1;
  for (let i = 0; i < n; i++) {
    const p0 = path[i];
    const p1 = path[i + 1];
    if (!finite(p0) || !finite(p1)) continue;
    let best: { s: number; h: Hazard } | null = null;
    for (const h of solid) {
      const s = h.kind === "tree" ? segCircleHit(p0, p1, h.c, h.r) : h.kind === "wall" ? segSegHit(p0, p1, h.a, h.b) : null;
      if (s !== null && (!best || s < best.s)) best = { s, h };
    }
    if (best) {
      const at = { x: p0.x + best.s * (p1.x - p0.x), y: p0.y + best.s * (p1.y - p0.y) };
      return { i, t: (i + best.s) / n, at, hazard: best.h };
    }
  }
  return null;
}

export type FlightResult = {
  status: ShotStatus;
  /** Where the ball comes to rest: the contact point, or the landing. */
  rest: Point;
  contact?: HazardContact;
  penalty: 0 | 1;
};

/**
 * Resolve a sampled flight. Order: tree/wall contact → blocked; non-finite landing → lost;
 * within radius of the target → in; landing in water → water (+1); |x| or |y| > PLANE → ob
 * (the same thresholds as the classic swing handler); otherwise ok.
 */
export function resolveFlight(path: Point[], hazards: readonly Hazard[], target: Point, radius: number): FlightResult {
  const contact = firstContact(path, hazards);
  if (contact) return { status: "blocked", rest: contact.at, contact, penalty: 0 };
  const rest = path[path.length - 1];
  if (!finite(rest)) return { status: "lost", rest, penalty: 0 };
  if (Math.hypot(rest.x - target.x, rest.y - target.y) <= radius) return { status: "in", rest, penalty: 0 };
  if (hazards.some((h) => h.kind === "water" && inPolygon(rest, h.poly))) return { status: "water", rest, penalty: 1 };
  if (Math.abs(rest.x) > PLANE || Math.abs(rest.y) > PLANE) return { status: "ob", rest, penalty: 0 };
  return { status: "ok", rest, penalty: 0 };
}
