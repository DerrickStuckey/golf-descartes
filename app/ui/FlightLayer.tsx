"use client";

import type { Env } from "../expr";
import { PLANE, type Hole, type Level, type Settings } from "../levels";
import { FLIGHT_SAMPLES, landingOf, samplePath, type FormulaSet } from "../engine/flight";
import type { Contact, Point } from "../engine/types";
import { clamp01, easeOut } from "../types";
import { CONTACT_DIGITS, fmt } from "./format";
import { withGuesses } from "./guess";

/* ---------------- Path helpers ---------------- */

const finite = (p: Point) => Number.isFinite(p.x) && Number.isFinite(p.y);
/** Keep wild samples drawable: the SVG clips at the view, but huge coordinates misrender. */
const LIM = 1000;
const clampPt = (p: Point): Point => ({ x: Math.max(-LIM, Math.min(LIM, p.x)), y: Math.max(-LIM, Math.min(LIM, p.y)) });
const lerp = (a: Point, b: Point, s: number): Point => ({ x: a.x + (b.x - a.x) * s, y: a.y + (b.y - a.y) * s });

/**
 * A full sampled path (as samplePath returns, FLIGHT_SAMPLES + 1 points) cut at parameter t,
 * where t = (i + s) / (n - 1) as in engine firstContact. The cut point is interpolated.
 * Paths of any other length are assumed to be already cut and are returned as is.
 */
export function pathUntil(path: Point[], t: number): Point[] {
  if (path.length !== FLIGHT_SAMPLES + 1) return path;
  return pathPrefix(path, Math.max(0, Math.min(1, t)));
}

/** The first fraction u in [0, 1] of a path, by sample index, ending on an interpolated point. */
export function pathPrefix(path: Point[], u: number): Point[] {
  if (path.length < 2 || u >= 1) return path;
  const f = Math.max(0, u) * (path.length - 1);
  const i = Math.floor(f);
  const s = f - i;
  const out = path.slice(0, i + 1);
  if (s > 0 && i + 1 < path.length) {
    const a = path[i];
    const b = path[i + 1];
    out.push(finite(a) && finite(b) ? lerp(a, b, s) : b);
  }
  return out;
}

/** The point a fraction u along a path (by sample index), or null where the path is undefined. */
export function pointOnPath(path: Point[], u: number): Point | null {
  if (path.length === 0) return null;
  const pre = pathPrefix(path, u);
  const p = pre[pre.length - 1];
  return finite(p) ? p : null;
}

/** Split a path into drawable runs, breaking at non-finite samples. */
export function pathRuns(path: Point[]): Point[][] {
  const runs: Point[][] = [];
  let cur: Point[] = [];
  for (const p of path) {
    if (finite(p)) cur.push(clampPt(p));
    else if (cur.length) {
      runs.push(cur);
      cur = [];
    }
  }
  if (cur.length) runs.push(cur);
  return runs.filter((r) => r.length > 1);
}

const pointsAttr = (run: Point[]) => run.map((p) => `${p.x},${-p.y}`).join(" ");

/* ---------------- Ghost path and mirror flag ---------------- */

const isFlight = (level: Level) => !!(level as { flight?: boolean }).flight;

/**
 * The player's theory as a route: the masked formulas with their guesses substituted,
 * sampled over the flight for `settings`. Null unless every guess parses (and the hole
 * has something hidden). Uses only the masked formulas, so nothing hidden leaks.
 */
export function ghostPathOf(
  hole: Pick<Hole, "masked" | "hidden" | "level">,
  guesses: Record<string, string>,
  settings: Settings,
  extraEnv: Env = {},
): Point[] | null {
  if (hole.hidden.length === 0) return null;
  const m = hole.masked;
  const defs: FormulaSet["defs"] = [];
  for (const d of m.defs) {
    const expr = withGuesses(d.expr, guesses);
    if (!expr) return null;
    defs.push({ name: d.name, expr });
  }
  const x = withGuesses(m.x, guesses);
  const y = withGuesses(m.y, guesses);
  if (!x || !y) return null;
  const path = samplePath({ defs, x, y }, settings, extraEnv, { flight: isFlight(hole.level) });
  return pathRuns(path).length ? path : null;
}

type MirrorFn = (s: Settings, fixed: Env) => Settings | null;

/** Whether settings lie outside the level's control ranges (or use an option it doesn't offer). */
export function outsideControls(level: Level, s: Settings): boolean {
  return level.free.some((c) =>
    c.kind === "slider"
      ? !(s.values[c.name] >= c.min - 1e-9 && s.values[c.name] <= c.max + 1e-9)
      : !c.options.includes(s.fns[c.name]),
  );
}

/**
 * Where to plant the mirror flag for `settings`: the landing of level.mirror(settings),
 * only when that mirror setting lies outside the control ranges (so it can't be played).
 *
 * This evaluates the true formulas, so pass only settings the player has already swung
 * (e.g. the latest shot's) or the solution once the hole is over, never the un-swung
 * current settings: for an exact mirror the flag sits on that settings' own landing.
 */
export function mirrorFlagAt(hole: Hole, settings: Settings, extraEnv: Env = {}): Point | null {
  const mirror = (hole.level as { mirror?: MirrorFn }).mirror;
  if (!mirror) return null;
  const twin = mirror(settings, hole.fixed);
  if (!twin || !outsideControls(hole.level, twin)) return null;
  const p = landingOf(hole, twin, extraEnv, { flight: isFlight(hole.level) });
  return finite(p) ? p : null;
}

/* ---------------- Rendering ---------------- */

const LINE = "#e5e7eb";
const GHOST = "#fbbf24";
const CONTACT = "#fde68a";
const CONTACT_FONT = 0.56;
const VIEW = PLANE + 1.9;

export function contactLabel(c: Contact) {
  const d = CONTACT_DIGITS;
  return `(${fmt(c.at.x, d)}, ${fmt(c.at.y, d)}) · t = ${fmt(c.t, d)}`;
}

/** A small burst at the contact point plus its "(x, y) · t = 0.432" label (below the point). */
export function ContactMarker({ contact }: { contact: Contact }) {
  const p = contact.at;
  const text = contactLabel(contact);
  const w = text.length * CONTACT_FONT * 0.6;
  const x = Math.min(VIEW - w / 2 - 0.15, Math.max(-VIEW + w / 2 + 0.15, p.x));
  // Below the point (the landing callout sits above), unless that leaves the view.
  const y = p.y < -PLANE + 1.5 ? -p.y - 0.75 : -p.y + 1.05;
  const rays = Array.from({ length: 8 }, (_, k) => (k * Math.PI) / 4);
  return (
    <g pointerEvents="none">
      <g stroke={CONTACT} strokeWidth={0.06} strokeLinecap="round">
        {rays.map((a, k) => (
          <line
            key={k}
            x1={p.x + Math.cos(a) * 0.3}
            y1={-p.y - Math.sin(a) * 0.3}
            x2={p.x + Math.cos(a) * (k % 2 ? 0.48 : 0.58)}
            y2={-p.y - Math.sin(a) * (k % 2 ? 0.48 : 0.58)}
          />
        ))}
      </g>
      <circle cx={p.x} cy={-p.y} r={0.12} fill={CONTACT} />
      <text
        x={x}
        y={y}
        fontSize={CONTACT_FONT}
        textAnchor="middle"
        fontFamily="ui-monospace, monospace"
        fill={CONTACT}
        stroke="rgba(0,0,0,0.65)"
        strokeWidth={0.1}
        paintOrder="stroke"
        strokeLinejoin="round"
      >
        {text}
      </text>
    </g>
  );
}

/** A faint flag where the out-of-range mirror setting would land. */
export function MirrorFlag({ at }: { at: Point }) {
  const x = at.x;
  const y = -at.y;
  const right = at.x < PLANE - 2.2;
  return (
    <g pointerEvents="none" opacity={0.45} aria-hidden="true">
      <line x1={x} y1={y} x2={x} y2={y - 1.8} stroke="#c4b5fd" strokeWidth={0.06} strokeDasharray="0.15 0.08" />
      <path d={`M ${x} ${y - 1.8} l ${right ? 0.8 : -0.8} 0.28 l ${right ? -0.8 : 0.8} 0.28 z`} fill="#c4b5fd" />
      <text
        x={right ? x + 0.2 : x - 0.2}
        y={y - 0.7}
        fontSize={0.42}
        textAnchor={right ? "start" : "end"}
        fontFamily="ui-monospace, monospace"
        fill="#c4b5fd"
      >
        mirror
      </text>
    </g>
  );
}

export type PastPath = { path: Point[]; latest: boolean };

/**
 * Traced flights on the plane. `past`: settled shots' routes (already cut at any contact);
 * the latest is drawn at full opacity, older ones faint. `live`: the route of the ball in
 * the air, grown to `progress` (0..1, eased here) unless `reduced` (then drawn whole).
 * `ghostPath` is the dashed theory route; `contact` gets a burst and label; `mirrorAt` a flag.
 */
export function FlightLayer({
  past = [],
  live,
  contact,
  pastContacts = [],
  ghostPath,
  mirrorAt,
  reduced = false,
}: {
  past?: PastPath[];
  live?: { path: Point[]; progress: number } | null;
  contact?: Contact | null;
  /** Earlier shots' contact points, drawn as faint dots. */
  pastContacts?: Contact[];
  ghostPath?: Point[] | null;
  mirrorAt?: Point | null;
  reduced?: boolean;
}) {
  const liveRuns = live ? pathRuns(reduced ? live.path : pathPrefix(live.path, easeOut01(live.progress))) : [];
  return (
    <g pointerEvents="none" aria-hidden="true">
      {past.map(({ path, latest }, i) =>
        pathRuns(path).map((run, j) => (
          <polyline
            key={`p${i}-${j}`}
            points={pointsAttr(run)}
            fill="none"
            stroke={LINE}
            strokeOpacity={latest ? 0.85 : 0.22}
            strokeWidth={latest ? 0.07 : 0.05}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )),
      )}
      {pastContacts.map((c, i) => (
        <circle key={`c${i}`} cx={c.at.x} cy={-c.at.y} r={0.1} fill={CONTACT} opacity={0.4} />
      ))}
      {ghostPath &&
        pathRuns(ghostPath).map((run, j) => (
          <polyline
            key={`g${j}`}
            points={pointsAttr(run)}
            fill="none"
            stroke={GHOST}
            strokeOpacity={0.75}
            strokeWidth={0.07}
            strokeDasharray="0.25 0.15"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ))}
      {liveRuns.map((run, j) => (
        <polyline
          key={`l${j}`}
          points={pointsAttr(run)}
          fill="none"
          stroke="#fff"
          strokeOpacity={0.9}
          strokeWidth={0.08}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      ))}
      {mirrorAt && <MirrorFlag at={mirrorAt} />}
      {contact && <ContactMarker contact={contact} />}
    </g>
  );
}

/** Flight progress (0..1) to the fraction of the route travelled; same easing as the classic arc. */
export const easeOut01 = (progress: number) => easeOut(clamp01(progress));
