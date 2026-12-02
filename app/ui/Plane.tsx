"use client";

import { useEffect, useState } from "react";
import { CURVE_LIMIT, PLANE, type Curve, type Level } from "../levels";
import { FLIGHT_MS, type Point, type Flight, clamp01, easeOut, easeInOut, prefersReducedMotion } from "../types";
import type { Contact, FlightShot } from "../engine/types";
import type { Hazard } from "../engine/hazards";
import { describeSettings } from "./format";
import { HazardLayer, WaterPattern, hasWater } from "./HazardLayer";
import { FlightLayer, pathUntil, pointOnPath, type PastPath } from "./FlightLayer";

/** How far past the grid a ball is ever drawn; the margin around the grid is a bit wider. */
export const EDGE = PLANE + 0.9;
export const PAD = 1.9;

/**
 * Where to draw a landing. Balls slightly off the grid are drawn where they landed;
 * anything further is pulled in (toward the tee) to just past the edge and marked `far`.
 */
export function placeOnPlane(p: Point): Point & { far: boolean } {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return { x: 0, y: 0, far: false };
  const m = Math.max(Math.abs(p.x), Math.abs(p.y));
  if (m <= EDGE) return { ...p, far: false };
  return { x: (p.x / m) * EDGE, y: (p.y / m) * EDGE, far: true };
}

/** Two chevrons pointing away from the tee: "it went further than this". */
export function FarMarker({ at, toward, color }: { at: Point; toward: Point; color: string }) {
  const angle = (Math.atan2(-toward.y, toward.x) * 180) / Math.PI;
  return (
    <g transform={`translate(${at.x} ${-at.y}) rotate(${angle})`} fill="none" stroke={color} strokeWidth={0.09} strokeLinecap="round" strokeLinejoin="round">
      <path d="M 0.42 -0.2 L 0.62 0 L 0.42 0.2" />
      <path d="M 0.68 -0.2 L 0.88 0 L 0.68 0.2" opacity={0.6} />
    </g>
  );
}

export type Box = { x0: number; y0: number; x1: number; y1: number };
export const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

export const GHOST_FONT = 0.45;
export const GHOST_TEXT = "your model";

/**
 * The player's theory: a dashed amber ring where their guesses say this swing lands.
 * `avoid`: boxes (SVG coordinates) the label should keep clear of, e.g. the hot/cold
 * callout and the flag.
 */
export function GhostBall({ at, avoid = [] }: { at: Point; avoid?: Box[] }) {
  const g = placeOnPlane(at);
  const w = GHOST_TEXT.length * GHOST_FONT * 0.6;
  const lim = PLANE + PAD;
  const box = (left: boolean, below: boolean): Box => {
    const x = left ? g.x - 0.5 : g.x + 0.5;
    const base = below ? -g.y + 0.9 : -g.y - 0.45;
    return { x0: left ? x - w : x, x1: left ? x : x + w, y0: base - GHOST_FONT, y1: base + 0.1 };
  };
  // Preferred side first (as before), then the other placements; the first clear one wins.
  const prefLeft = g.x > PLANE - 3.5;
  const prefBelow = g.y > PLANE - 1.2;
  const options: [boolean, boolean][] = [
    [prefLeft, prefBelow],
    [!prefLeft, prefBelow],
    [prefLeft, !prefBelow],
    [!prefLeft, !prefBelow],
  ];
  const fits = (b: Box) => b.x0 >= -lim && b.x1 <= lim && b.y0 >= -lim && b.y1 <= lim;
  const pick =
    options.find(([l, b]) => {
      const bx = box(l, b);
      return fits(bx) && !avoid.some((a) => overlaps(bx, a));
    }) ?? options[0];
  const [labelLeft, labelBelow] = pick;
  return (
    <g pointerEvents="none" aria-hidden="true">
      <circle cx={g.x} cy={-g.y} r={0.34} fill="none" stroke="#fbbf24" strokeWidth={0.07} strokeDasharray="0.15 0.1" opacity={0.85} />
      {g.far && <FarMarker at={g} toward={at} color="#fbbf24" />}
      <text
        x={labelLeft ? g.x - 0.5 : g.x + 0.5}
        y={labelBelow ? -g.y + 0.9 : -g.y - 0.45}
        textAnchor={labelLeft ? "end" : "start"}
        fontSize={GHOST_FONT}
        fontFamily="ui-monospace, monospace"
        fill="#fbbf24"
        opacity={0.85}
      >
        {GHOST_TEXT}
      </text>
    </g>
  );
}

export function CurveLayer({ curve }: { curve: Curve }) {
  const color = "#fbbf24";
  return (
    <g pointerEvents="none">
      {curve.segments.map((seg, i) => (
        <polyline
          key={i}
          points={seg.map((p) => `${p.x},${-p.y}`).join(" ")}
          fill="none"
          stroke={color}
          strokeOpacity={0.85}
          strokeWidth={0.09}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      ))}
      {curve.dots.map((d) => (
        <g key={d.label}>
          <circle cx={d.p.x} cy={-d.p.y} r={0.22} fill={color} />
          <text x={d.p.x + 0.35} y={-d.p.y - 0.3} fontSize={0.5} fontFamily="ui-monospace, monospace" fill={color}>
            {d.label}
          </text>
        </g>
      ))}
      {curve.current && Math.abs(curve.current.x) <= CURVE_LIMIT && Math.abs(curve.current.y) <= CURVE_LIMIT && (
        <circle cx={curve.current.x} cy={-curve.current.y} r={0.38} fill="none" stroke="#fff" strokeWidth={0.08} />
      )}
    </g>
  );
}

export function Plane({
  level,
  hole,
  shots,
  flight,
  onFlightDone,
  onLand,
  onCup,
  curve,
  feedback,
  ghost,
  hazards,
  paths,
  flightPath,
  contact,
  ghostPath,
  mirrorAt,
  nextPin,
}: {
  level: Level;
  hole: Point;
  /** Classic Shot[] is assignable; flight shots may carry `contact` (their routes come via `paths`). */
  shots: FlightShot[];
  flight: Flight | null;
  onFlightDone: () => void;
  /** Fires once when the arc touches down (before any settle animation). */
  onLand?: () => void;
  /** Fires once when a holed ball drops into the cup. */
  onCup?: () => void;
  curve?: Curve | null;
  feedback?: Feedback | null;
  /** Where the player's guessed constants say the current settings would land. */
  ghost?: Point | null;
  /*
   * Flight-hole extras. All optional: when absent the plane renders exactly as for classic holes.
   */
  /** Trees, walls and water. */
  hazards?: Hazard[];
  /**
   * Each shot's full sampled route (samplePath output), aligned with `shots`; a missing
   * entry draws no route. Routes are cut at the shot's own `contact.t`.
   */
  paths?: (Point[] | null | undefined)[];
  /**
   * The full sampled route of the ball now in flight (the latest shot). When given, the
   * ball follows it (cut at `contact.t`) instead of the classic lerp arc.
   */
  flightPath?: Point[] | null;
  /** The latest shot's contact: a burst and "(x, y) · t" label, shown once the ball gets there. */
  contact?: Contact | null;
  /** The theory route (ghostPathOf), dashed; hidden during a flight like the ghost ball. */
  ghostPath?: Point[] | null;
  /** The mirror flag (mirrorFlagAt). */
  mirrorAt?: Point | null;
  /** Moving-pin holes: where the pin goes after the next stroke (a faint dashed flag). */
  nextPin?: Point | null;
}) {
  // Progress is stored with the flight it belongs to, so an interrupted flight's
  // progress (which can exceed 1 in the settle phase) never leaks into the next one.
  const [anim, setAnim] = useState<{ flight: Flight | null; progress: number }>({ flight: null, progress: 0 });
  const progress = anim.flight === flight ? anim.progress : 0;
  // Hovering (or tapping) any landed ball labels every ball with its settings.
  const [showTips, setShowTips] = useState(false);

  useEffect(() => {
    if (!flight) return;
    let raf = 0;
    const start = performance.now();
    const total = FLIGHT_MS + flight.settle;
    let landed = false;
    let cupped = false;
    const loop = () => {
      const elapsed = performance.now() - start;
      if (!landed && elapsed >= FLIGHT_MS) {
        landed = true;
        onLand?.();
      }
      if (flight.status === "in" && !cupped && elapsed >= FLIGHT_MS + flight.settle * 0.6) {
        cupped = true;
        onCup?.();
      }
      if (elapsed >= total) {
        setAnim({ flight: null, progress: 0 });
        onFlightDone();
        return;
      }
      setAnim({ flight, progress: elapsed / FLIGHT_MS });
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // onFlightDone is a stable setter wrapper; restart only for a new flight
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flight]);

  const grid = [];
  for (let i = -PLANE; i <= PLANE; i++) {
    const major = i % 5 === 0;
    const axis = i === 0;
    const stroke = axis ? "rgba(255,255,255,0.35)" : major ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.05)";
    grid.push(
      <line key={`v${i}`} x1={i} y1={-PLANE} x2={i} y2={PLANE} stroke={stroke} strokeWidth={axis ? 0.06 : 0.03} />,
      <line key={`h${i}`} x1={-PLANE} y1={i} x2={PLANE} y2={i} stroke={stroke} strokeWidth={axis ? 0.06 : 0.03} />,
    );
    if (major && !axis) {
      grid.push(
        <text key={`tx${i}`} x={i} y={0.75} fontSize={0.55} textAnchor="middle" fill="rgba(255,255,255,0.35)">{i}</text>,
        <text key={`ty${i}`} x={-0.35} y={-i + 0.2} fontSize={0.55} textAnchor="end" fill="rgba(255,255,255,0.35)">{i}</text>,
      );
    }
  }

  let ball: React.ReactNode = null;
  let flagTilt = 0;
  if (flight && progress > 1 && flight.settle > 0 && !flight.lost) {
    // Settle phase: purely visual, and every path ends exactly at the true landing point
    // (a holed ball ends in the cup, where its recorded landing already is).
    const u = clamp01(((progress - 1) * FLIGHT_MS) / flight.settle);
    const L = placeOnPlane(flight.to);
    const BALL_R = 0.28;
    let bx = L.x;
    let by = L.y;
    let lift = 0;
    let r = BALL_R;
    let dust: React.ReactNode = null;
    if (flight.status === "in") {
      // Roll to the centre of the cup, then drop (shrink) into it; the flag wobbles.
      const a = easeInOut(clamp01(u / 0.45));
      bx = L.x + (hole.x - L.x) * a;
      by = L.y + (hole.y - L.y) * a;
      r = BALL_R * (1 - easeOut(clamp01((u - 0.45) / 0.4)));
      flagTilt = 9 * Math.sin(18 * u) * Math.exp(-3 * u) * (1 - u);
    } else if (flight.lip) {
      // Lip-out: run to the rim, curl ~70° around it, then spin back out to the landing.
      const dx = L.x - hole.x;
      const dy = L.y - hole.y;
      const rimR = level.radius + 0.05;
      const a0 = Math.atan2(dy, dx);
      // Curl in the direction the ball was travelling across the cup.
      const fx = L.x - flight.from.x;
      const fy = L.y - flight.from.y;
      const dir = fx * dy - fy * dx >= 0 ? 1 : -1;
      const rimAt = (ang: number) => ({ x: hole.x + rimR * Math.cos(ang), y: hole.y + rimR * Math.sin(ang) });
      const start = rimAt(a0);
      const end = rimAt(a0 + dir * ((70 * Math.PI) / 180));
      let p: Point;
      if (u < 0.4) {
        const k = easeOut(u / 0.4);
        p = { x: L.x + (start.x - L.x) * k, y: L.y + (start.y - L.y) * k };
      } else if (u < 0.75) {
        p = rimAt(a0 + dir * ((70 * Math.PI) / 180) * easeInOut((u - 0.4) / 0.35));
      } else {
        const k = easeInOut((u - 0.75) / 0.25);
        p = { x: end.x + (L.x - end.x) * k, y: end.y + (L.y - end.y) * k };
      }
      if (u >= 1) p = { x: L.x, y: L.y };
      bx = p.x;
      by = p.y;
    } else if ((flight.status as string) === "water") {
      // Splash: the ball sinks while rings spread.
      r = BALL_R * (1 - easeOut(clamp01(u / 0.7)));
      dust = (
        <g fill="none" stroke="#67e8f9" strokeWidth={0.06}>
          <circle cx={L.x} cy={-L.y} r={0.3 + u * 1.1} opacity={0.7 * (1 - u)} />
          <circle cx={L.x} cy={-L.y} r={0.2 + u * 0.6} opacity={0.5 * (1 - u)} />
        </g>
      );
    } else {
      // A small hop and a puff of dust at the landing.
      lift = Math.sin(Math.PI * u) * 0.35;
      r = BALL_R + Math.sin(Math.PI * u) * 0.04;
      dust = (
        <circle cx={L.x} cy={-L.y} r={0.3 + u * 0.9} fill="none" stroke="#d6d3d1" strokeWidth={0.05} opacity={0.6 * (1 - u)} />
      );
    }
    ball = (
      <g pointerEvents="none">
        {dust}
        {r > 0.01 && (
          <>
            <ellipse cx={bx} cy={-by} rx={0.3 * (r / BALL_R)} ry={0.18 * (r / BALL_R)} fill="rgba(0,0,0,0.45)" />
            <circle cx={bx} cy={-by - lift} r={r} fill="#fff" stroke="rgba(0,0,0,0.3)" strokeWidth={0.04} />
          </>
        )}
      </g>
    );
  } else if (flight && flightPath) {
    // Traced flight: the ball rides its own route (stopping at a contact), with a small lift.
    const t = Math.min(1, progress);
    const reduced = prefersReducedMotion();
    const route = contact ? pathUntil(flightPath, contact.t) : flightPath;
    const p = pointOnPath(route, reduced ? 1 : easeOut(t));
    const height = reduced ? 0 : Math.sin(Math.PI * t);
    if (p) {
      const g = placeOnPlane(p);
      ball = (
        <g opacity={flight.lost ? 1 - t : 1}>
          <ellipse cx={g.x} cy={-g.y} rx={0.3 + height * 0.15} ry={0.18 + height * 0.08} fill="rgba(0,0,0,0.45)" />
          <circle cx={g.x} cy={-g.y - height * 1.2} r={0.28 + height * 0.18} fill="#fff" stroke="rgba(0,0,0,0.3)" strokeWidth={0.04} />
        </g>
      );
    }
  } else if (flight) {
    const t = Math.min(1, progress);
    const ease = 1 - Math.pow(1 - t, 2);
    if (flight.lost) {
      // Undefined shot: the ball climbs off the tee and fades out without landing.
      const rise = ease * 4;
      ball = (
        <g opacity={1 - t}>
          <ellipse cx={0} cy={0} rx={0.3 * (1 - t)} ry={0.18 * (1 - t)} fill="rgba(0,0,0,0.45)" />
          <circle cx={0} cy={-rise} r={0.28 + t * 0.35} fill="#fff" stroke="rgba(0,0,0,0.3)" strokeWidth={0.04} />
        </g>
      );
    }
    const to = placeOnPlane(flight.to);
    const gx = flight.from.x + (to.x - flight.from.x) * ease;
    const gy = flight.from.y + (to.y - flight.from.y) * ease;
    const height = Math.sin(Math.PI * t);
    if (!flight.lost) ball = (
      <g>
        <ellipse cx={gx} cy={-gy} rx={0.3 + height * 0.2} ry={0.18 + height * 0.1} fill="rgba(0,0,0,0.45)" />
        <circle cx={gx} cy={-gy - height * 2.2} r={0.28 + height * 0.25} fill="#fff" stroke="rgba(0,0,0,0.3)" strokeWidth={0.04} />
      </g>
    );
  }

  const settled = flight ? shots.slice(0, -1) : shots;
  const last = settled[settled.length - 1];

  // Traced routes, hazards' contacts, the theory route and the mirror flag (flight holes only).
  let flightLayer: React.ReactNode = null;
  if (paths || flightPath || contact || ghostPath || mirrorAt) {
    const past: PastPath[] = [];
    settled.forEach((s, i) => {
      const path = paths?.[i];
      if (path) past.push({ path: s.contact ? pathUntil(path, s.contact.t) : path, latest: !flight && s === last });
    });
    const arrived = !flight || progress >= 1;
    flightLayer = (
      <FlightLayer
        past={past}
        live={flight && flightPath ? { path: contact ? pathUntil(flightPath, contact.t) : flightPath, progress } : null}
        reduced={!!flight && prefersReducedMotion()}
        contact={arrived ? contact : null}
        pastContacts={settled.flatMap((s) => (s.contact && s.contact !== contact ? [s.contact] : []))}
        ghostPath={flight ? null : ghostPath}
        mirrorAt={mirrorAt}
      />
    );
  }

  const TIP_FONT = 0.46;
  const TIP_H = 0.75;
  const tips = showTips
    ? settled.flatMap((s, i) => {
        if (s.status === "lost") return [];
        const p = placeOnPlane(s.landing);
        const text = describeSettings(level, s.settings);
        const w = text.length * TIP_FONT * 0.6 + 0.4;
        // Alternate above/below to keep neighbours apart, flipping near the edges.
        let above = i % 2 === 0;
        if (p.y > PLANE - 2) above = false;
        if (p.y < -PLANE + 2) above = true;
        const top = above ? -p.y - 0.5 - TIP_H : -p.y + 0.5;
        const left = Math.min(PLANE - w, Math.max(-PLANE, p.x - w / 2));
        return [
          <g key={`tip${i}`} pointerEvents="none">
            <rect x={left} y={top} width={w} height={TIP_H} rx={0.15} fill="rgba(10,10,10,0.88)" stroke="rgba(255,255,255,0.2)" strokeWidth={0.03} />
            <text x={left + w / 2} y={top + TIP_H / 2 + TIP_FONT * 0.35} fontSize={TIP_FONT} textAnchor="middle" fontFamily="ui-monospace, monospace" fill="#fff">
              {text}
            </text>
          </g>,
        ];
      })
    : [];

  return (
    <svg
      viewBox={`${-PLANE - PAD} ${-PLANE - PAD} ${2 * (PLANE + PAD)} ${2 * (PLANE + PAD)}`}
      className="aspect-square w-full rounded-2xl border border-white/10 bg-[#0d1f17]"
      role="img"
      aria-label={`The x–y plane. The hole is a circle of radius ${level.radius}.`}
    >
      <defs>
        <radialGradient id="green" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#2f7a4d" stopOpacity={0.9} />
          <stop offset="100%" stopColor="#1f5a37" stopOpacity={0.6} />
        </radialGradient>
        {hasWater(hazards) && <WaterPattern />}
      </defs>
      {/* the grid itself; the darker band around it is off the grid */}
      <rect x={-PLANE} y={-PLANE} width={2 * PLANE} height={2 * PLANE} fill="rgba(255,255,255,0.025)" stroke="rgba(255,255,255,0.2)" strokeWidth={0.05} />
      {grid}
      <text x={PLANE + 0.1} y={-0.25} fontSize={0.7} textAnchor="end" fill="rgba(255,255,255,0.6)" fontStyle="italic">x</text>
      <text x={0.3} y={-PLANE + 0.5} fontSize={0.7} fill="rgba(255,255,255,0.6)" fontStyle="italic">y</text>

      {/* green + hole */}
      <circle cx={hole.x} cy={-hole.y} r={level.radius * 2.6} fill="url(#green)" />
      {hazards && hazards.length > 0 && <HazardLayer hazards={hazards} />}
      <circle cx={hole.x} cy={-hole.y} r={level.radius} fill="#07130c" stroke="#a7f3d0" strokeWidth={0.06} />
      <g transform={flagTilt ? `rotate(${flagTilt} ${hole.x} ${-hole.y})` : undefined}>
        <line x1={hole.x} y1={-hole.y} x2={hole.x} y2={-hole.y - 3} stroke="#e5e7eb" strokeWidth={0.07} />
        <path d={`M ${hole.x} ${-hole.y - 3} l 1.3 0.45 l -1.3 0.45 z`} fill="#f43f5e" />
      </g>
      {nextPin && (
        <g pointerEvents="none" opacity={0.35} aria-hidden="true">
          <circle cx={nextPin.x} cy={-nextPin.y} r={level.radius} fill="none" stroke="#a7f3d0" strokeWidth={0.05} strokeDasharray="0.2 0.12" />
          <line x1={nextPin.x} y1={-nextPin.y} x2={nextPin.x} y2={-nextPin.y - 2.2} stroke="#e5e7eb" strokeWidth={0.05} strokeDasharray="0.15 0.08" />
          <path d={`M ${nextPin.x} ${-nextPin.y - 2.2} l 1 0.35 l -1 0.35 z`} fill="#f43f5e" />
          <text x={nextPin.x + 0.2} y={-nextPin.y - 0.6} fontSize={0.42} fontFamily="ui-monospace, monospace" fill="#e5e7eb">
            next
          </text>
        </g>
      )}

      {/* tee */}
      <rect x={-0.25} y={-0.25} width={0.5} height={0.5} fill="none" stroke="rgba(255,255,255,0.4)" strokeWidth={0.05} transform="rotate(45)" />

      {flightLayer}

      {/* previous shots */}
      {settled.map((s, i) => {
        const p = placeOnPlane(s.landing);
        const isLast = s === last;
        if (s.status === "lost") return null;
        return (
          <g
            key={i}
            opacity={isLast || showTips ? 1 : 0.45}
            className="cursor-help"
            onMouseEnter={() => setShowTips(true)}
            onMouseLeave={() => setShowTips(false)}
            onClick={() => setShowTips((v) => !v)}
          >
            <circle cx={p.x} cy={-p.y} r={0.65} fill="transparent" />
            <circle cx={p.x} cy={-p.y} r={s.status === "in" ? 0.16 : isLast ? 0.28 : 0.2} fill={s.status === "in" ? "#fff" : s.status === "ob" ? "#fb7185" : s.status === "water" ? "#67e8f9" : s.status === "blocked" ? "#fde68a" : "#e5e7eb"} />
            {p.far && <FarMarker at={p} toward={s.landing} color="#fb7185" />}
            {!showTips && (
              // Keep the label on the inward side when the ball is near or past an edge.
              <text
                x={p.x > PLANE - 1.5 ? p.x - 0.4 : p.x + 0.4}
                y={p.y > PLANE - 1 ? -p.y + 0.85 : -p.y - 0.3}
                textAnchor={p.x > PLANE - 1.5 ? "end" : "start"}
                fontSize={0.5}
                fill="rgba(255,255,255,0.7)"
              >
                {s.status === "ob" ? `${i + 1} OB` : s.status === "water" ? `${i + 1} +1` : i + 1}
              </text>
            )}
          </g>
        );
      })}
      {ghost && !flight && (
        <GhostBall
          at={ghost}
          avoid={[
            // flag and cup
            { x0: hole.x - level.radius - 0.1, x1: hole.x + 1.5, y0: -hole.y - 3.1, y1: -hole.y + level.radius + 0.1 },
            ...(feedback ? [feedbackBox(feedback)] : []),
          ]}
        />
      )}
      {curve && <CurveLayer curve={curve} />}
      {tips}
      {!flight && feedback && <FeedbackLayer key={feedback.key} fb={feedback} />}
      {ball}
    </svg>
  );
}

/** Ripple ring and popping callout over the ball that just landed. */
export type Feedback = { at: Point; color: string; text: string; key: number; ripple: boolean };

export const FB_FONT = 0.8;

/** Where the callout text sits (SVG coordinates): its centre x, baseline y and width. */
export function feedbackPlacement(fb: Feedback) {
  const p = fb.at;
  const w = fb.text.length * FB_FONT * 0.58;
  const lo = -PLANE - PAD + w / 2 + 0.2;
  const hi = PLANE + PAD - w / 2 - 0.2;
  const x = Math.min(hi, Math.max(lo, p.x));
  // Above the ball, unless that would leave the top of the view.
  const y = p.y > PLANE - 1.5 ? -p.y + 1.2 + FB_FONT * 0.7 : -p.y - 1.2;
  return { x, y, w };
}

export function feedbackBox(fb: Feedback): Box {
  const { x, y, w } = feedbackPlacement(fb);
  return { x0: x - w / 2 - 0.15, x1: x + w / 2 + 0.15, y0: y - FB_FONT, y1: y + 0.2 };
}

export function FeedbackLayer({ fb }: { fb: Feedback }) {
  const FONT = FB_FONT;
  const p = fb.at;
  const { x, y } = feedbackPlacement(fb);
  return (
    <g pointerEvents="none">
      {fb.ripple && (
        <circle className="gd-ripple" cx={p.x} cy={-p.y} r={1} fill="none" stroke={fb.color} strokeWidth={0.06} />
      )}
      <text
        className="gd-pop"
        x={x}
        y={y}
        fontSize={FONT}
        fontWeight={700}
        textAnchor="middle"
        fill={fb.color}
        stroke="rgba(0,0,0,0.65)"
        strokeWidth={0.14}
        paintOrder="stroke"
        strokeLinejoin="round"
      >
        {fb.text}
      </text>
    </g>
  );
}
