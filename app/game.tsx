"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CONSTANTS, evaluate, evaluateDefs, precedence, type Expr } from "./expr";
import {
  CURVE_LIMIT, DAILY_SALT, LEVELS, PLANE, computeShot, dailyHole, exploreCurve, generateHole, nudge,
  type Curve, type Hole, type Level, type Settings, type Slider,
} from "./levels";
import * as sfx from "./sfx";

const MAX_SHOTS = 10;
const FLIGHT_MS = 900;

type Point = { x: number; y: number };
type Shot = { settings: Settings; landing: Point; status: "ok" | "in" | "ob" | "lost" };

function initSettings(level: Level): Settings {
  const settings: Settings = { values: {}, fns: {} };
  for (const c of level.free) {
    if (c.kind === "fn") settings.fns[c.name] = c.options[0];
    else settings.values[c.name] = c.init ?? Math.min(c.max, Math.max(c.min, 0));
  }
  return settings;
}

function fmt(n: number, digits = 2) {
  if (!Number.isFinite(n)) return "undefined";
  return (Math.round(n * 10 ** digits) / 10 ** digits).toFixed(digits).replace(/\.?0+$/, "") || "0";
}

function scoreName(strokes: number, par: number) {
  if (strokes === 1) return "Hole in one!";
  const d = strokes - par;
  if (d <= -3) return "Albatross!";
  if (d === -2) return "Eagle!";
  if (d === -1) return "Birdie!";
  if (d === 0) return "Par";
  if (d === 1) return "Bogey";
  if (d === 2) return "Double bogey";
  return `+${d}`;
}

function relPar(d: number) {
  return d === 0 ? "E" : d > 0 ? `+${fmt(d, 1)}` : fmt(d, 1);
}

/* ---------------- Formula rendering ---------------- */

/** Guesses for hidden constants, keyed by label: they drive the theory ghost and the reveal check. */
const GuessContext = createContext<{
  guesses: Record<string, string>;
  setGuess: (label: string, v: string) => void;
  /**
   * True hidden values by label, filled in only once the hole is over. The revealed
   * formula node can't be used: substitute() tidies `+ -3` into `- 3`, flipping its sign.
   */
  truth: Record<string, number>;
}>({
  guesses: {},
  setGuess: () => {},
  truth: {},
});

/** Hangs its content just below the wrapped element without affecting the formula's layout. */
function Below({ children, below }: { children: React.ReactNode; below: React.ReactNode }) {
  return (
    <span className="relative inline-block">
      {children}
      {below && (
        <span className="absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap text-base not-italic">{below}</span>
      )}
    </span>
  );
}

function GuessBox({ label }: { label: string }) {
  const { guesses, setGuess } = useContext(GuessContext);
  return (
    <input
      type="text"
      autoComplete="off"
      spellCheck={false}
      value={guesses[label] ?? ""}
      onChange={(ev) => setGuess(label, ev.target.value)}
      placeholder="guess"
      aria-label={`Your guess for ${label}`}
      className="block w-12 rounded border border-white/10 bg-black/40 px-1 py-0.5 text-center font-mono text-[11px] text-white placeholder:text-white/20"
    />
  );
}

/** A side of a guess: a decimal, optionally times π ("2π", "-1.5pi"), or a bare "π" / "-π". */
function parseGuessTerm(t: string): number | null {
  const m = /^([+-]?)((?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)?(π)?$/i.exec(t);
  if (!m || (!m[2] && !m[3])) return null;
  const n = (m[2] ? Number(m[2]) : 1) * (m[3] ? Math.PI : 1) * (m[1] === "-" ? -1 : 1);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse a player's guess: decimals ("1.5", "-.4"), fractions ("3/4", "-1/2"),
 * and π forms ("π", "pi", "-π/2", "2π/3"). Anything else (including "") is null.
 */
function parseGuess(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const s = raw.trim().replace(/\u2212/g, "-").replace(/\s+/g, "").replace(/pi/gi, "π");
  if (!s) return null;
  const parts = s.split("/");
  if (parts.length > 2) return null;
  const p = parseGuessTerm(parts[0]);
  if (p === null) return null;
  if (parts.length === 1) return p;
  const q = parseGuessTerm(parts[1]);
  if (q === null || q === 0) return null;
  const v = p / q;
  return Number.isFinite(v) ? v : null;
}

/**
 * The formula with every hidden constant replaced by the player's guess, or null if
 * any guess is missing or unreadable. Masked nodes still carry the true value, so it
 * must never be used here: a missing guess means no ghost, never a fallback.
 */
function withGuesses(e: Expr, guesses: Record<string, string>): Expr | null {
  switch (e.kind) {
    case "num": {
      if (!e.mask) return e;
      const g = parseGuess(guesses[e.mask]);
      return g === null ? null : { kind: "num", value: g };
    }
    case "var":
      return e;
    case "neg":
    case "fn":
    case "call": {
      const arg = withGuesses(e.arg, guesses);
      return arg && { ...e, arg };
    }
    case "bin": {
      const left = withGuesses(e.left, guesses);
      const right = withGuesses(e.right, guesses);
      return left && right && { ...e, left, right };
    }
  }
}

/** How close a guess came to the revealed value. */
function guessVerdict(guess: number, value: number): "exact" | "close" | "miss" {
  const d = Math.abs(guess - value);
  return d < 1e-6 ? "exact" : d < 0.5 ? "close" : "miss";
}

function GuessNote({ label }: { label: string }) {
  const { guesses, truth } = useContext(GuessContext);
  const raw = guesses[label]?.trim();
  if (!raw) return null;
  const g = parseGuess(raw);
  const value = truth[label];
  if (g === null || value === undefined) return <span className="font-mono text-[11px] text-white/40">guess {raw}</span>;
  const v = guessVerdict(g, value);
  return v === "exact" ? (
    <span className="font-mono text-[11px] text-emerald-300">✓ called it</span>
  ) : v === "close" ? (
    <span className="font-mono text-[11px] text-amber-300">≈ guess {raw}</span>
  ) : (
    <span className="font-mono text-[11px] text-rose-300">✗ guess {raw}</span>
  );
}

/** A hidden (or just revealed) constant, as a number node with `mask` or `reveal` set. */
function marked(e: Expr): { label: string; hidden: boolean } | null {
  if (e.kind !== "num") return null;
  if (e.mask) return { label: e.mask, hidden: true };
  if (e.reveal) return { label: e.reveal, hidden: false };
  return null;
}

/** The guess box (while hidden) or the player's guess (once revealed) for a marked constant. */
function underMarked(m: { label: string; hidden: boolean }) {
  return m.hidden ? <GuessBox label={m.label} /> : <GuessNote label={m.label} />;
}

function hasMarked(e: Expr): boolean {
  switch (e.kind) {
    case "num":
      return !!marked(e);
    case "var":
      return false;
    case "neg":
    case "fn":
    case "call":
      return hasMarked(e.arg);
    case "bin":
      return hasMarked(e.left) || hasMarked(e.right);
  }
}

/**
 * `bare`: render a marked constant without its guess box, because an enclosing
 * element (e.g. a whole power a^?) carries it instead.
 */
function Formula({ e, bare = false }: { e: Expr; bare?: boolean }) {
  const child = (c: Expr, paren: boolean, childBare = false) => {
    const inner = <Formula e={c} bare={childBare} />;
    return paren ? <>({inner})</> : inner;
  };

  let body: React.ReactNode;
  switch (e.kind) {
    case "num": {
      const m = marked(e);
      if (!m) {
        body = <span className="text-amber-300/90">{e.value < 0 ? `(−${-e.value})` : e.value}</span>;
        break;
      }
      const chip = m.hidden ? (
        <span className="rounded bg-amber-300/15 px-1 font-semibold not-italic text-amber-300" title="Hidden constant, revealed when the hole is over">
          {m.label}
        </span>
      ) : (
        <span className="rounded bg-amber-300/15 px-1 font-semibold text-amber-200">{e.value < 0 ? `(−${-e.value})` : e.value}</span>
      );
      body = bare ? chip : <Below below={underMarked(m)}>{chip}</Below>;
      break;
    }
    case "var":
      body =
        e.name in CONSTANTS ? (
          <span className="text-amber-300/90">{e.name}</span>
        ) : (
          <span className="italic text-sky-300">{e.name}</span>
        );
      break;
    case "neg":
      body = <>−{child(e.arg, precedence(e.arg) < 3)}</>;
      break;
    case "fn":
      body = (
        <>
          <span className="text-violet-300">{e.fn}</span>({child(e.arg, false)})
        </>
      );
      break;
    case "call":
      body = (
        <>
          <span className="italic text-rose-300">{e.name}</span>({child(e.arg, false)})
        </>
      );
      break;
    case "bin": {
      const p = precedence(e);
      const lp = precedence(e.left) < p || (e.op === "^" && precedence(e.left) <= p);
      const rp = e.op !== "^" && (precedence(e.right) < p || (e.op !== "+" && e.op !== "*" && precedence(e.right) === p));
      if (e.op === "^") {
        // A hidden exponent keeps its box under the whole power so the "?" still reads as a superscript.
        const m = marked(e.right);
        const power = (
          <>
            {child(e.left, lp)}
            <sup className="text-[0.7em]">{child(e.right, false, !!m)}</sup>
          </>
        );
        body = m ? <Below below={underMarked(m)}>{power}</Below> : power;
      } else {
        const sym = e.op === "*" ? "·" : e.op === "-" ? "−" : e.op;
        body = (
          <>
            {child(e.left, lp)}
            <span className="mx-1 text-white/50">{sym}</span>
            {child(e.right, rp)}
          </>
        );
      }
    }
  }

  return <span>{body}</span>;
}

function FormulaLine({ label, e }: { label: string; e: Expr }) {
  return (
    <div className={`flex max-w-full flex-wrap items-baseline gap-x-2 font-mono text-base sm:text-lg ${hasMarked(e) ? "pb-7" : ""}`}>
      <span className="px-1 italic text-white">{label}</span>
      <span className="text-white/40">=</span>
      <span className="break-words">
        <Formula e={e} />
      </span>
    </div>
  );
}

/* ---------------- The x–y plane ---------------- */

/**
 * `lost`: the shot was undefined (e.g. a divide by zero), so the ball just fades away.
 * `settle`: ms of purely visual landing juice after the arc (hop, lip-out or cup drop);
 * 0 under reduced motion. `lip`: a near miss that curls around the rim.
 */
type Flight = { from: Point; to: Point; lost: boolean; status: Shot["status"]; lip: boolean; settle: number };

function prefersReducedMotion() {
  try {
    return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function settleMs(status: Shot["status"], lip: boolean) {
  if (prefersReducedMotion() || status === "lost") return 0;
  if (status === "in") return 520;
  return lip ? 400 : 220;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeOut = (v: number) => 1 - Math.pow(1 - v, 2);
const easeInOut = (v: number) => (v < 0.5 ? 2 * v * v : 1 - Math.pow(-2 * v + 2, 2) / 2);

/** How far past the grid a ball is ever drawn; the margin around the grid is a bit wider. */
const EDGE = PLANE + 0.9;
const PAD = 1.9;

/**
 * Where to draw a landing. Balls slightly off the grid are drawn where they landed;
 * anything further is pulled in (toward the tee) to just past the edge and marked `far`.
 */
function placeOnPlane(p: Point): Point & { far: boolean } {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return { x: 0, y: 0, far: false };
  const m = Math.max(Math.abs(p.x), Math.abs(p.y));
  if (m <= EDGE) return { ...p, far: false };
  return { x: (p.x / m) * EDGE, y: (p.y / m) * EDGE, far: true };
}

/** Two chevrons pointing away from the tee: "it went further than this". */
function FarMarker({ at, toward, color }: { at: Point; toward: Point; color: string }) {
  const angle = (Math.atan2(-toward.y, toward.x) * 180) / Math.PI;
  return (
    <g transform={`translate(${at.x} ${-at.y}) rotate(${angle})`} fill="none" stroke={color} strokeWidth={0.09} strokeLinecap="round" strokeLinejoin="round">
      <path d="M 0.42 -0.2 L 0.62 0 L 0.42 0.2" />
      <path d="M 0.68 -0.2 L 0.88 0 L 0.68 0.2" opacity={0.6} />
    </g>
  );
}

type Box = { x0: number; y0: number; x1: number; y1: number };
const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

const GHOST_FONT = 0.45;
const GHOST_TEXT = "your model";

/**
 * The player's theory: a dashed amber ring where their guesses say this swing lands.
 * `avoid`: boxes (SVG coordinates) the label should keep clear of, e.g. the hot/cold
 * callout and the flag.
 */
function GhostBall({ at, avoid = [] }: { at: Point; avoid?: Box[] }) {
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

function CurveLayer({ curve }: { curve: Curve }) {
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

function Plane({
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
}: {
  level: Level;
  hole: Point;
  shots: Shot[];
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
      </defs>
      {/* the grid itself; the darker band around it is off the grid */}
      <rect x={-PLANE} y={-PLANE} width={2 * PLANE} height={2 * PLANE} fill="rgba(255,255,255,0.025)" stroke="rgba(255,255,255,0.2)" strokeWidth={0.05} />
      {grid}
      <text x={PLANE + 0.1} y={-0.25} fontSize={0.7} textAnchor="end" fill="rgba(255,255,255,0.6)" fontStyle="italic">x</text>
      <text x={0.3} y={-PLANE + 0.5} fontSize={0.7} fill="rgba(255,255,255,0.6)" fontStyle="italic">y</text>

      {/* green + hole */}
      <circle cx={hole.x} cy={-hole.y} r={level.radius * 2.6} fill="url(#green)" />
      <circle cx={hole.x} cy={-hole.y} r={level.radius} fill="#07130c" stroke="#a7f3d0" strokeWidth={0.06} />
      <g transform={flagTilt ? `rotate(${flagTilt} ${hole.x} ${-hole.y})` : undefined}>
        <line x1={hole.x} y1={-hole.y} x2={hole.x} y2={-hole.y - 3} stroke="#e5e7eb" strokeWidth={0.07} />
        <path d={`M ${hole.x} ${-hole.y - 3} l 1.3 0.45 l -1.3 0.45 z`} fill="#f43f5e" />
      </g>

      {/* tee */}
      <rect x={-0.25} y={-0.25} width={0.5} height={0.5} fill="none" stroke="rgba(255,255,255,0.4)" strokeWidth={0.05} transform="rotate(45)" />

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
            <circle cx={p.x} cy={-p.y} r={s.status === "in" ? 0.16 : isLast ? 0.28 : 0.2} fill={s.status === "in" ? "#fff" : s.status === "ob" ? "#fb7185" : "#e5e7eb"} />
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
                {s.status === "ob" ? `${i + 1} OB` : i + 1}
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

/* ---------------- Celebration confetti ---------------- */

const CONFETTI_MS = 1600;
const CONFETTI_GRAVITY = 14;
const CONFETTI_MIXED = ["#34d399", "#7dd3fc", "#fbbf24", "#fb7185", "#c4b5fd"];
const CONFETTI_GOLD = ["#fbbf24", "#fde68a", "#f59e0b"];

type Particle = { vx: number; vy: number; spin: number; rot0: number; color: string; w: number; h: number };

/**
 * A burst from the hole, drawn in its own SVG layer above the score card so it isn't
 * dimmed by the overlay. Positions are a closed-form function of time, so the only
 * state is the clock. Not mounted under reduced motion.
 */
function Confetti({ at, count, gold }: { at: Point; count: number; gold: boolean }) {
  const [particles] = useState<Particle[]>(() => {
    const colors = gold ? CONFETTI_GOLD : CONFETTI_MIXED;
    return Array.from({ length: count }, () => {
      const ang = Math.random() * Math.PI * 2;
      const speed = 5 + Math.random() * 7;
      return {
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed - 7, // screen y is down: bias upward
        spin: (Math.random() - 0.5) * 900,
        rot0: Math.random() * 360,
        color: colors[Math.floor(Math.random() * colors.length)],
        w: 0.25,
        h: 0.12,
      };
    });
  });
  const [t, setT] = useState(0);
  useEffect(() => {
    let raf = 0;
    const start = performance.now();
    const loop = () => {
      const ms = performance.now() - start;
      setT(Math.min(ms, CONFETTI_MS) / 1000);
      if (ms < CONFETTI_MS) raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
  if (t * 1000 >= CONFETTI_MS) return null;
  const fade = clamp01((CONFETTI_MS / 1000 - t) / 0.4);
  return (
    <svg
      viewBox={`${-PLANE - PAD} ${-PLANE - PAD} ${2 * (PLANE + PAD)} ${2 * (PLANE + PAD)}`}
      className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      aria-hidden="true"
    >
      <g opacity={fade}>
        {particles.map((p, i) => {
          const x = at.x + p.vx * t;
          const y = -at.y + p.vy * t + 0.5 * CONFETTI_GRAVITY * t * t;
          return (
            <rect
              key={i}
              x={-p.w / 2}
              y={-p.h / 2}
              width={p.w}
              height={p.h}
              fill={p.color}
              transform={`translate(${x} ${y}) rotate(${p.rot0 + p.spin * t})`}
            />
          );
        })}
      </g>
    </svg>
  );
}

/* ---------------- Best-score persistence (per-viewer convenience) ---------------- */

const STORE_KEY = "golf-descartes-best";
const bestListeners = new Set<() => void>();
function subscribeBest(cb: () => void) {
  bestListeners.add(cb);
  return () => bestListeners.delete(cb);
}
function readBestRaw(): string {
  try {
    return localStorage.getItem(STORE_KEY) || "{}";
  } catch {
    return "{}";
  }
}
function parseBest(raw: string): Record<number, number> {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
function saveBest(b: Record<number, number>) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(b));
  } catch {
    /* ignore */
  }
  bestListeners.forEach((cb) => cb());
}

/* ---------------- Daily course persistence and sharing ---------------- */

type Mode = "practice" | "daily";
/** One finished (or in-progress, for daily) hole as the share grid needs it. */
type HoleRecord = { shots: Shot[]; target: Point; score: number | null; detective?: boolean };
type DailyHoleRecord = HoleRecord & { guesses: Record<string, string> };
type DailyStore = { v: 1; holes: Record<number, DailyHoleRecord> };

const DAILY_PREFIX = `golf-descartes-daily-${DAILY_SALT}-`;
const PICKED_UP = MAX_SHOTS + 2;

/** Today's local date as YYYY-MM-DD. */
function localDate(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function isPoint(p: unknown): p is Point {
  return !!p && typeof (p as Point).x === "number" && typeof (p as Point).y === "number";
}

function readDaily(date: string): DailyStore {
  const empty: DailyStore = { v: 1, holes: {} };
  try {
    const raw = JSON.parse(localStorage.getItem(DAILY_PREFIX + date) || "null");
    if (!raw || raw.v !== 1 || typeof raw.holes !== "object" || !raw.holes) return empty;
    const holes: Record<number, DailyHoleRecord> = {};
    for (const [k, r] of Object.entries(raw.holes as Record<string, Partial<DailyHoleRecord>>)) {
      const i = Number(k);
      if (!(i >= 0 && i < LEVELS.length) || !r || !Array.isArray(r.shots) || !isPoint(r.target)) continue;
      holes[i] = {
        shots: r.shots.filter((s) => s && isPoint(s.landing) && s.settings).slice(0, MAX_SHOTS),
        target: r.target,
        score: typeof r.score === "number" ? r.score : null,
        detective: !!r.detective,
        guesses: r.guesses && typeof r.guesses === "object" ? r.guesses : {},
      };
    }
    return { v: 1, holes };
  } catch {
    return empty;
  }
}

function writeDaily(date: string, store: DailyStore) {
  try {
    localStorage.setItem(DAILY_PREFIX + date, JSON.stringify(store));
    // Older days' courses are never needed again. Only prune strictly older dates: a tab
    // still pinned to yesterday must never delete today's progress written by another tab.
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith("golf-descartes-daily-") || k === DAILY_PREFIX + date) continue;
      const m = /(\d{4}-\d{2}-\d{2})$/.exec(k);
      // Other salts / malformed keys are stale formats; dated keys go only if older.
      if (!k.startsWith(DAILY_PREFIX) || !m || m[1] < date) localStorage.removeItem(k);
    }
  } catch {
    /* ignore */
  }
}

/** Merge a patch into one hole of a day's stored course and return the new store. */
function patchDaily(date: string, i: number, patch: Partial<DailyHoleRecord> & { target: Point }): DailyStore {
  const store = readDaily(date);
  const prev = store.holes[i] ?? { shots: [], score: null, guesses: {} };
  const next: DailyStore = { v: 1, holes: { ...store.holes, [i]: { ...prev, ...patch } } };
  writeDaily(date, next);
  return next;
}

function scoreEmoji(score: number, par: number) {
  if (score >= PICKED_UP) return "❌";
  const d = score - par;
  return score === 1 || d <= -2 ? "🦅" : d === -1 ? "🐦" : d === 0 ? "⛳" : d === 1 ? "🟨" : "🟥";
}

function shotDot(s: Shot, target: Point) {
  if (s.status === "in") return "⛳";
  if (s.status === "lost" || s.status === "ob") return "⚫";
  const d = Math.hypot(s.landing.x - target.x, s.landing.y - target.y);
  return d < 1 ? "🟢" : d < 3 ? "🟡" : d < 6 ? "🟠" : "🔴";
}

/** Spoiler-free result: scores and how close each swing came, never constants or coordinates. */
function shareText(label: string, card: (number | null)[], history: (HoleRecord | null)[]) {
  const total = card.reduce<number>((a, v) => a + (v ?? 0), 0);
  const par = card.reduce<number>((a, v, i) => a + (v === null ? 0 : LEVELS[i].par), 0);
  const lines = [`Golf DesCartes ${label} ${relPar(total - par)} (${total}/${par})`];
  card.forEach((sc, i) => {
    if (sc === null) return;
    const h = history[i];
    const dots = h ? h.shots.map((s) => shotDot(s, h.target)).join("") : "";
    lines.push(`${i + 1} ${scoreEmoji(sc, LEVELS[i].par)} ${dots}${h?.detective ? " 🔍" : ""}`.trimEnd());
  });
  return lines.join("\n");
}

const MODE_KEY = "golf-descartes-mode";
function readMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === "daily" ? "daily" : "practice";
  } catch {
    return "practice";
  }
}
function saveMode(m: Mode) {
  try {
    localStorage.setItem(MODE_KEY, m);
  } catch {
    /* ignore */
  }
}

/** Where a daily round opens: the first unfinished hole of that day's course. */
function firstOpenDaily(store: DailyStore) {
  const first = LEVELS.findIndex((_, i) => store.holes[i]?.score == null);
  return first === -1 ? 0 : first;
}

/** The opening state: practice hole 1, or (after a reload mid-daily) today's course. */
function initialState() {
  const mode = readMode();
  const today = localDate();
  const daily = readDaily(today);
  if (mode === "daily") {
    const idx = firstOpenDaily(daily);
    const rec = daily.holes[idx];
    const saved = rec?.shots ?? [];
    const last = saved[saved.length - 1];
    return {
      mode, today, daily, idx,
      hole: dailyHole(today, idx),
      shots: saved,
      guesses: rec?.guesses ?? {},
      settings: last ? { values: { ...last.settings.values }, fns: { ...last.settings.fns } } : initSettings(LEVELS[idx]),
      replay: rec?.score != null,
    };
  }
  return {
    mode, today, daily, idx: 0,
    hole: generateHole(LEVELS[0]),
    shots: [] as Shot[],
    guesses: {} as Record<string, string>,
    settings: initSettings(LEVELS[0]),
    replay: false,
  };
}

function flushDailyGuesses(p: { today: string; idx: number; target: Point; guesses: Record<string, string> } | null) {
  if (!p) return;
  const rec = readDaily(p.today).holes[p.idx];
  if (!rec && Object.values(p.guesses).every((g) => !g)) return;
  if (rec && JSON.stringify(rec.guesses) === JSON.stringify(p.guesses)) return;
  patchDaily(p.today, p.idx, { target: p.target, guesses: p.guesses });
}

/** A practice hole parked while the player visits the daily course. */
type PracticeStash = { idx: number; hole: Hole; settings: Settings; shots: Shot[]; guesses: Record<string, string> };

function msToMidnight() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return next.getTime() - now.getTime();
}

/** `date`: the course the player is on. Once the local date differs, a new course is ready. */
function NextCourse({ date, onReady }: { date: string; onReady: () => void }) {
  const [now, setNow] = useState(() => ({ left: msToMidnight(), day: localDate() }));
  useEffect(() => {
    const id = setInterval(() => setNow({ left: msToMidnight(), day: localDate() }), 1000);
    return () => clearInterval(id);
  }, []);
  const left = now.left;
  if (now.day !== date) {
    return (
      <button type="button" onClick={onReady} className="mt-2 font-mono text-xs text-emerald-300 underline">
        A new course is ready. Play it
      </button>
    );
  }
  const s = Math.floor(left / 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    <p className="mt-2 font-mono text-xs text-white/50">
      Next course in {p(Math.floor(s / 3600))}:{p(Math.floor(s / 60) % 60)}:{p(s % 60)}
    </p>
  );
}

function ShareButton({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const copy = async () => {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      // Older browsers / insecure contexts: the hidden-textarea copy trick.
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    setState(ok ? "copied" : "manual");
    if (ok) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setState("idle"), 1500);
    }
  };
  return (
    <div className="mt-3 flex flex-col items-center gap-2">
      <pre className="rounded-lg bg-black/40 px-3 py-2 text-left font-mono text-xs leading-relaxed text-white/80">{text}</pre>
      <button
        type="button"
        onClick={copy}
        className="rounded-lg border border-emerald-300/40 px-4 py-1.5 text-sm text-emerald-200 hover:border-emerald-300/70 hover:text-emerald-100"
      >
        <span aria-live="polite">{state === "copied" ? "Copied!" : "Copy result"}</span>
      </button>
      {state === "manual" && (
        <textarea
          readOnly
          autoFocus
          rows={Math.min(11, text.split("\n").length)}
          value={text}
          onFocus={(e) => e.currentTarget.select()}
          aria-label="Result to copy"
          className="w-64 rounded border border-white/15 bg-black/40 p-2 font-mono text-xs text-white"
        />
      )}
    </div>
  );
}

/* ---------------- Game ---------------- */

// Holes are randomized, so render only in the browser to avoid a server/client mismatch.
const noopSubscribe = () => () => {};
export default function FunctionGolfApp() {
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  if (!mounted) return <div className="min-h-[80vh]" />;
  return <FunctionGolf />;
}

function describeSettings(level: Level, s: Settings) {
  return level.free
    .map((c) => (c.kind === "fn" ? `${c.name}=${s.fns[c.name]}` : `${c.name}=${fmt(s.values[c.name])}`))
    .join(" ");
}

/**
 * Text box for a slider value: focusing clears it for typing; leaving it empty (or
 * invalid) keeps the old value. Valid numbers apply as you type.
 */
function NumberBox({
  s,
  value,
  disabled,
  onChange,
}: {
  s: Slider;
  value: number;
  disabled: boolean;
  onChange: (n: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string) => {
    const n = Number(text);
    if (text.trim() !== "" && text.trim() !== "-" && Number.isFinite(n)) onChange(Math.min(s.max, Math.max(s.min, n)));
  };
  return (
    <input
      type="text"
      inputMode="decimal"
      value={draft ?? fmt(value)}
      disabled={disabled}
      onFocus={() => setDraft("")}
      onChange={(e) => {
        setDraft(e.target.value);
        commit(e.target.value);
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
      }}
      className="w-20 rounded-md border border-white/10 bg-black/40 px-2 py-1 text-right font-mono text-sm text-white placeholder:text-white/25 disabled:opacity-50"
      placeholder={fmt(value)}
      aria-label={`${s.name} value`}
    />
  );
}

const REPEAT_DELAY_MS = 350;
const REPEAT_EVERY_MS = 60;

/** A − or + button: one step on press, then auto-repeats while held. */
function StepButton({
  label,
  disabled,
  onStep,
  children,
}: {
  label: string;
  disabled: boolean;
  onStep: () => void;
  children: React.ReactNode;
}) {
  const timers = useRef<{ delay?: ReturnType<typeof setTimeout>; every?: ReturnType<typeof setInterval> }>({});
  const stepRef = useRef(onStep);
  useEffect(() => {
    stepRef.current = onStep;
  });
  const stop = useCallback(() => {
    clearTimeout(timers.current.delay);
    clearInterval(timers.current.every);
    timers.current = {};
  }, []);
  useEffect(() => stop, [stop]);
  useEffect(() => {
    if (disabled) stop();
  }, [disabled, stop]);
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault(); // keep focus where it is and avoid text selection on long press
        sfx.unlock();
        stop();
        stepRef.current();
        timers.current.delay = setTimeout(() => {
          timers.current.every = setInterval(() => stepRef.current(), REPEAT_EVERY_MS);
        }, REPEAT_DELAY_MS);
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => e.preventDefault()}
      // Pointer presses step in onPointerDown; this only handles keyboard activation (detail 0).
      onClick={(e) => {
        if (e.detail === 0) stepRef.current();
      }}
      className="flex h-8 w-8 shrink-0 touch-manipulation select-none items-center justify-center rounded-lg border border-white/10 font-mono text-base text-white/60 transition-colors hover:border-white/25 hover:text-white active:bg-white/10 disabled:opacity-40 disabled:hover:border-white/10 disabled:hover:text-white/60"
    >
      {children}
    </button>
  );
}

function SliderControl({
  s,
  value,
  disabled,
  onChange,
  onStep,
}: {
  s: Slider;
  value: number;
  disabled: boolean;
  onChange: (n: number) => void;
  /** Move by k grid steps (applied to the latest value, so held buttons don't go stale). */
  onStep: (k: number) => void;
}) {
  return (
    <div className="flex items-center gap-2 sm:gap-3">
      <span className="w-5 font-mono text-lg italic text-sky-300">{s.name}</span>
      <StepButton label={`decrease ${s.name}`} disabled={disabled || value <= s.min} onStep={() => onStep(-1)}>
        −
      </StepButton>
      <input
        type="range"
        min={s.min}
        max={s.max}
        step={s.step}
        value={value}
        disabled={disabled}
        aria-label={s.name}
        onPointerDown={() => sfx.unlock()}
        onChange={(e) => {
          const v = Number(e.target.value);
          sfx.tick((v - s.min) / (s.max - s.min));
          onChange(v);
        }}
        className="h-3 min-w-0 flex-1 cursor-pointer accent-emerald-400 disabled:opacity-50 [&::-moz-range-thumb]:h-5 [&::-moz-range-thumb]:w-5 [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:w-5"
      />
      <StepButton label={`increase ${s.name}`} disabled={disabled || value >= s.max} onStep={() => onStep(1)}>
        +
      </StepButton>
      <NumberBox s={s} value={value} disabled={disabled} onChange={onChange} />
    </div>
  );
}

/** A near miss within this many hole radii plays the rim (lip-out) sound. */
const LIP_FACTOR = 1.5;
/** The drawn green's radius, in hole radii. */
const GREEN_FACTOR = 2.6;

/* ---------------- Hot/cold landing feedback ---------------- */

type HotColdTier = "in" | "lost" | "ob" | "lip" | "close" | "warmer" | "colder" | "far";

const HOT = "#34d399";
const WARM = "#fbbf24";
const COOL = "#7dd3fc";
const COLD = "#fb7185";

const TIER_STYLE: Record<HotColdTier, { color: string; text: string }> = {
  in: { color: HOT, text: "" },
  lost: { color: "#c4b5fd", text: "Vanished!" },
  ob: { color: COLD, text: "OB!" },
  lip: { color: HOT, text: "Lipped out!" },
  close: { color: HOT, text: "So close!" },
  warmer: { color: WARM, text: "Warmer" },
  colder: { color: COOL, text: "Colder" },
  far: { color: COLD, text: "Off the green" },
};

/** Ignore distance changes smaller than this when calling a swing warmer or colder. */
const DELTA_EPS = 0.05;

function distToPin(s: Shot, target: Point): number | null {
  return s.status === "lost" ? null : Math.hypot(s.landing.x - target.x, s.landing.y - target.y);
}

/**
 * How the latest swing did, in distance to the pin only (never a direction in control
 * space). `prevDist` is from the most recent earlier swing that actually landed.
 */
function hotCold(shots: Shot[], target: Point, radius: number) {
  const last = shots[shots.length - 1];
  if (!last) return null;
  const dist = distToPin(last, target);
  let prevDist: number | null = null;
  for (let i = shots.length - 2; i >= 0 && prevDist === null; i--) prevDist = distToPin(shots[i], target);
  let tier: HotColdTier;
  if (last.status === "in") tier = "in";
  else if (last.status === "lost" || dist === null) tier = "lost";
  else if (last.status === "ob") tier = "ob";
  else if (dist < LIP_FACTOR * radius) tier = "lip";
  else if (dist < GREEN_FACTOR * radius) tier = "close";
  else if (prevDist !== null && dist < prevDist - DELTA_EPS) tier = "warmer";
  else if (prevDist !== null && dist > prevDist + DELTA_EPS) tier = "colder";
  else tier = "far";
  const delta = dist !== null && prevDist !== null ? dist - prevDist : null;
  return { last, dist, prevDist, delta, tier, ...TIER_STYLE[tier] };
}

/** A signed number to `digits` decimals, always with an explicit sign (e.g. +3.0, −1.5). */
function signed(n: number, digits = 1) {
  const r = Math.round(n * 10 ** digits) / 10 ** digits;
  if (r === 0) return (0).toFixed(digits);
  return `${r > 0 ? "+" : "−"}${Math.abs(r).toFixed(digits)}`;
}

/** What changed between two swings' controls, e.g. "a +2" or "f sin→cos". */
function controlChanges(level: Level, a: Settings, b: Settings) {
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
function SwingDelta({ level, prev, cur }: { level: Level; prev: Shot; cur: Shot }) {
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

/** Ripple ring and popping callout over the ball that just landed. */
type Feedback = { at: Point; color: string; text: string; key: number; ripple: boolean };

const FB_FONT = 0.8;

/** Where the callout text sits (SVG coordinates): its centre x, baseline y and width. */
function feedbackPlacement(fb: Feedback) {
  const p = fb.at;
  const w = fb.text.length * FB_FONT * 0.58;
  const lo = -PLANE - PAD + w / 2 + 0.2;
  const hi = PLANE + PAD - w / 2 - 0.2;
  const x = Math.min(hi, Math.max(lo, p.x));
  // Above the ball, unless that would leave the top of the view.
  const y = p.y > PLANE - 1.5 ? -p.y + 1.2 + FB_FONT * 0.7 : -p.y - 1.2;
  return { x, y, w };
}

function feedbackBox(fb: Feedback): Box {
  const { x, y, w } = feedbackPlacement(fb);
  return { x0: x - w / 2 - 0.15, x1: x + w / 2 + 0.15, y0: y - FB_FONT, y1: y + 0.2 };
}

function FeedbackLayer({ fb }: { fb: Feedback }) {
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

function MuteButton() {
  const [muted, setMutedState] = useState(() => sfx.isMuted());
  const toggle = () => {
    const next = !muted;
    sfx.setMuted(next);
    setMutedState(next);
    if (!next) {
      sfx.unlock();
      sfx.tick(0.5);
    }
  };
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={muted}
      aria-label="Mute sound"
      title={muted ? "Sound off" : "Sound on"}
      className="rounded-lg border border-white/10 p-1.5 text-white/60 transition-colors hover:border-white/25 hover:text-white"
    >
      <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor" fillOpacity={0.15} />
        {muted ? (
          <path d="m16 9 5 6m0-6-5 6" />
        ) : (
          <>
            <path d="M15.5 8.5a5 5 0 0 1 0 7" />
            <path d="M18.5 5.5a9 9 0 0 1 0 13" />
          </>
        )}
      </svg>
    </button>
  );
}

function FunctionGolf() {
  const [init] = useState(initialState);
  const [levelIdx, setLevelIdx] = useState(init.idx);
  const [hole, setHole] = useState<Hole>(init.hole);
  const level = hole.level;
  const target = hole.target;

  const [settings, setSettings] = useState<Settings>(init.settings);
  const [shots, setShots] = useState<Shot[]>(init.shots);
  const [guesses, setGuesses] = useState<Record<string, string>>(init.guesses);
  const [flight, setFlight] = useState<Flight | null>(null);
  const holeOver = (shots.some((s) => s.status === "in") || shots.length >= MAX_SHOTS) && !flight;
  const guessCtx = useMemo(
    () => ({
      guesses,
      setGuess: (label: string, v: string) => setGuesses((g) => ({ ...g, [label]: v })),
      // Only ever filled once the hole is over, so nothing can leak the hidden values early.
      truth: holeOver ? Object.fromEntries(hole.hidden.map((h) => [h.label, h.value])) : {},
    }),
    [guesses, holeOver, hole],
  );
  /** This hole's score just beat a stored best (set where saveBest is called). */
  const [newBest, setNewBest] = useState(false);
  /** Explore mode (unlocked by sinking the ball): which control is held fixed. */
  const [hold, setHold] = useState<string | null>(null);
  const [card, setCard] = useState<(number | null)[]>(() => LEVELS.map(() => null));
  /** Practice: the latest finished result per hole, for the share grid. */
  const [history, setHistory] = useState<(HoleRecord | null)[]>(() => LEVELS.map(() => null));
  const [mode, setMode] = useState<Mode>(init.mode);
  /** The daily course's date, fixed when daily mode is entered (so a midnight rollover can't swap pins mid-hole). */
  const [today, setToday] = useState(init.today);
  const [daily, setDaily] = useState<DailyStore>(init.daily);
  /** The hole was reopened from the daily store already finished: no fanfare or confetti again. */
  const [replay, setReplay] = useState(init.replay);
  /** The practice hole in progress, kept while the player is on the daily course. */
  const practiceStash = useRef<PracticeStash | null>(null);
  /**
   * What the scoreboard showed when the latest swing was hit. While the ball is in the
   * air (and dropping), the card, best and share text stay as they were, so the result
   * isn't given away before the landing. Storage is still written at swing time.
   */
  const [frozen, setFrozen] = useState<{ card: (number | null)[]; best: number | undefined; share: string } | null>(null);
  const bestRaw = useSyncExternalStore(subscribeBest, readBestRaw, () => "{}");
  const best = useMemo(() => parseBest(bestRaw), [bestRaw]);

  const strokes = shots.length;
  const holed = shots.some((s) => s.status === "in");
  const outOfShots = !holed && shots.length >= MAX_SHOTS;
  const finished = (holed || outOfShots) && !flight;
  const busy = !!flight || holed || outOfShots;
  const exploring = holed && !flight && hold !== null;
  // While exploring, the controls move again (but there's no swinging).
  const locked = busy && !exploring;
  const sweep = exploring ? level.free.find((c) => c.name !== hold) : undefined;
  const curve = useMemo(
    () => (exploring && sweep ? exploreCurve(hole, settings, sweep) : null),
    [exploring, sweep, hole, settings],
  );
  // Hidden constants stay masked until the hole is over.
  const shown = finished ? hole : hole.masked;

  /* ----- Theory ghost: the current settings, evaluated with the player's guesses ----- */
  const ghost = useMemo(() => {
    if (finished || hole.hidden.length === 0) return null;
    const m = hole.masked;
    const defs: { name: string; expr: Expr }[] = [];
    for (const d of m.defs) {
      const expr = withGuesses(d.expr, guesses);
      if (!expr) return null;
      defs.push({ name: d.name, expr });
    }
    const gx = withGuesses(m.x, guesses);
    const gy = withGuesses(m.y, guesses);
    if (!gx || !gy) return null;
    const env = evaluateDefs(defs, settings.values, settings.fns);
    const p = { x: evaluate(gx, env, settings.fns), y: evaluate(gy, env, settings.fns) };
    return Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null;
  }, [finished, hole, guesses, settings]);
  const ghostMiss = ghost ? Math.hypot(ghost.x - target.x, ghost.y - target.y) : null;
  /** Per hidden constant: the parsed guess and how it compares (only computed once revealed). */
  const calls = finished
    ? hole.hidden.map((h) => {
        const g = parseGuess(guesses[h.label]);
        return { ...h, raw: guesses[h.label]?.trim() ?? "", verdict: g === null ? null : guessVerdict(g, h.value) };
      })
    : [];
  const detective = calls.length > 0 && calls.every((c) => c.verdict === "exact");

  /* ----- Celebration (visual/audio only; runs once the flight and drop are over) ----- */
  const ace = holed && strokes === 1;
  const fanfareTier: sfx.FanfareTier = !holed
    ? "over"
    : ace
      ? "ace"
      : strokes < level.par
        ? "under"
        : strokes === level.par
          ? "par"
          : "over";
  const confettiCount = !holed ? 0 : ace ? 60 : strokes - level.par <= -2 ? 40 : strokes - level.par === -1 ? 24 : 0;
  const [reducedMotion] = useState(prefersReducedMotion);
  useEffect(() => {
    if (!finished || replay) return;
    const id = setTimeout(() => sfx.fanfare(fanfareTier), 120);
    return () => clearTimeout(id);
  }, [finished, fanfareTier, replay]);

  /**
   * Open hole idx. Practice rolls a fresh pin. Daily rebuilds the date's seeded hole and
   * replays its stored swings, so a refresh or revisit can't reroll the pin or the attempt.
   */
  const goTo = useCallback(
    (idx: number, m: Mode = mode, date: string = today) => {
      setLevelIdx(idx);
      setFlight(null);
      setFrozen(null);
      setHold(null);
      setNewBest(false);
      if (m === "daily") {
        const rec = readDaily(date).holes[idx];
        const saved = rec?.shots ?? [];
        const last = saved[saved.length - 1];
        setHole(dailyHole(date, idx));
        setShots(saved);
        setGuesses(rec?.guesses ?? {});
        setSettings(
          last ? { values: { ...last.settings.values }, fns: { ...last.settings.fns } } : initSettings(LEVELS[idx]),
        );
        setReplay(rec?.score != null);
        return;
      }
      setHole(generateHole(LEVELS[idx]));
      setSettings(initSettings(LEVELS[idx]));
      setShots([]);
      setGuesses({});
      setReplay(false);
    },
    [mode, today],
  );

  const switchMode = (m: Mode) => {
    saveMode(m);
    if (m === "daily") {
      // Park the practice hole (pin, swings, guesses, controls) so coming back resumes it.
      if (mode === "practice") practiceStash.current = { idx: levelIdx, hole, settings, shots, guesses };
      const date = localDate();
      const store = readDaily(date);
      setToday(date);
      setDaily(store);
      setMode("daily");
      goTo(firstOpenDaily(store), "daily", date);
    } else {
      setMode("practice");
      const stash = practiceStash.current;
      practiceStash.current = null;
      if (stash) {
        setLevelIdx(stash.idx);
        setFlight(null);
        setFrozen(null);
        setHold(null);
        setNewBest(false);
        setHole(stash.hole);
        setSettings(stash.settings);
        setShots(stash.shots);
        setGuesses(stash.guesses);
        // A finished hole comes back quietly: no second fanfare, confetti or shake.
        setReplay(stash.shots.some((x) => x.status === "in") || stash.shots.length >= MAX_SHOTS);
        return;
      }
      const first = card.findIndex((v) => v === null);
      goTo(first === -1 ? 0 : first, "practice");
    }
  };

  // Daily: keep guesses with the stored hole. Typing is debounced; whatever is still
  // pending is flushed once when leaving the hole, the mode or the page.
  const pendingGuesses = useRef<{ today: string; idx: number; target: Point; guesses: Record<string, string> } | null>(null);
  useEffect(() => {
    if (mode !== "daily") return;
    pendingGuesses.current = { today, idx: levelIdx, target: hole.target, guesses };
    const id = setTimeout(() => {
      flushDailyGuesses(pendingGuesses.current);
      pendingGuesses.current = null;
    }, 300);
    return () => clearTimeout(id);
  }, [mode, today, levelIdx, guesses, hole.target]);
  useEffect(
    () => () => {
      // Cleanups run before the next render's effects, so this is still the hole being left.
      flushDailyGuesses(pendingGuesses.current);
      pendingGuesses.current = null;
    },
    [mode, today, levelIdx],
  );

  const dailyCard = useMemo(() => LEVELS.map((_, i) => daily.holes[i]?.score ?? null), [daily]);
  const shownCard = mode === "daily" ? dailyCard : card;
  const liveShare = shownCard.every((v) => v !== null)
    ? mode === "daily"
      ? shareText(today, dailyCard, LEVELS.map((_, i) => daily.holes[i] ?? null))
      : shareText("Practice", card, history)
    : "";
  // While a swing is in the air, show the scoreboard as it was when it was hit.
  const hideResult = !!flight && !!frozen;
  const viewCard = hideResult ? frozen.card : shownCard;
  const viewBest = hideResult ? frozen.best : best[levelIdx];
  const viewShare = hideResult ? frozen.share : liveShare;
  const listShots = flight ? shots.slice(0, -1) : shots;
  const totalPlayed = viewCard.reduce<number>((a, v) => a + (v ?? 0), 0);
  const parPlayed = viewCard.reduce<number>((a, v, i) => a + (v === null ? 0 : LEVELS[i].par), 0);
  const allDone = viewCard.every((v) => v !== null);

  const swing = () => {
    if (busy) return;
    sfx.unlock();
    sfx.thwack();
    const { x, y } = computeShot(hole, settings);
    let status: Shot["status"] = "ok";
    if (!Number.isFinite(x) || !Number.isFinite(y)) status = "lost";
    else if (Math.hypot(x - target.x, y - target.y) <= level.radius) status = "in";
    else if (Math.abs(x) > PLANE || Math.abs(y) > PLANE) status = "ob";
    const snapshot = { values: { ...settings.values }, fns: { ...settings.fns } };
    const shot: Shot = { settings: snapshot, landing: { x, y }, status };
    const allShots = [...shots, shot];
    setFrozen({ card: viewCard, best: viewBest, share: viewShare });
    setShots(allShots);
    const lip = status === "ok" && Math.hypot(x - target.x, y - target.y) < LIP_FACTOR * level.radius;
    setFlight({
      from: { x: 0, y: 0 },
      to: { x, y },
      lost: status === "lost",
      status,
      lip,
      settle: settleMs(status, lip),
    });
    const nShots = shots.length + 1;
    const ended = status === "in" || nShots >= MAX_SHOTS;
    const score = ended ? (status === "in" ? strokes + 1 : PICKED_UP) : null;
    // Recorded at the swing that ends the hole; only shown once the hole is over.
    const called =
      ended &&
      hole.hidden.length > 0 &&
      hole.hidden.every((h) => {
        const g = parseGuess(guesses[h.label]);
        return g !== null && guessVerdict(g, h.value) === "exact";
      });
    if (mode === "daily") {
      setDaily(patchDaily(today, levelIdx, { shots: allShots, target, score, guesses, detective: called }));
    }
    if (score !== null) {
      if (mode === "practice") {
        setCard((c) => c.map((v, i) => (i === levelIdx ? score : v)));
        setHistory((h) => h.map((v, i) => (i === levelIdx ? { shots: allShots, target, score, detective: called } : v)));
      }
      if (status === "in" && (best[levelIdx] === undefined || score < best[levelIdx])) {
        if (best[levelIdx] !== undefined) setNewBest(true);
        saveBest({ ...best, [levelIdx]: score });
      }
    }
  };

  const onFlightDone = () => {
    setFlight(null);
    setFrozen(null);
  };

  // Landing sounds fire at touchdown; the cup sound waits for the visual drop (onCup).
  const onLand = () => {
    const s = shots[shots.length - 1];
    if (!s || s.status === "in") return;
    if (s.status === "ob") sfx.splash();
    else if (s.status === "lost") sfx.vanish();
    else if (Math.hypot(s.landing.x - target.x, s.landing.y - target.y) < LIP_FACTOR * level.radius) sfx.lipOut();
    else sfx.thud(Math.min(1, Math.hypot(s.landing.x, s.landing.y) / PLANE));
  };

  /* ----- Fast controls: steppers and keyboard ----- */

  /** Which control the nudge keys move (0 or 1); set by focusing or pressing a control row. */
  const [activeControl, setActiveControl] = useState(0);
  // Latest settings, so held stepper buttons and key repeats never step from a stale value.
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  /** Move control `idx` by k grid steps (a fn control cycles its options). */
  const stepControl = (idx: number, k: number) => {
    const c = level.free[idx];
    if (!c || locked) return;
    const cur = settingsRef.current;
    let next: Settings;
    if (c.kind === "fn") {
      const n = c.options.length;
      const at = Math.max(0, c.options.indexOf(cur.fns[c.name]));
      const o = c.options[(((at + Math.sign(k)) % n) + n) % n];
      next = { ...cur, fns: { ...cur.fns, [c.name]: o } };
      sfx.tick(c.options.indexOf(o) / Math.max(1, n - 1));
    } else {
      const v = nudge(c, cur.values[c.name], k);
      if (v === cur.values[c.name]) return;
      next = { ...cur, values: { ...cur.values, [c.name]: v } };
      sfx.tick((v - c.min) / (c.max - c.min));
    }
    settingsRef.current = next;
    setSettings(next);
  };

  const restoreLast = () => {
    const s = shots[shots.length - 1];
    if (busy || !s) return;
    setSettings({ values: { ...s.settings.values }, fns: { ...s.settings.fns } });
  };

  // The window listener is attached once and reads everything through this ref.
  const live = useRef({ swing, stepControl, restoreLast, goTo, busy, locked, finished, holed, exploring, levelIdx, activeControl, level, mode });
  useEffect(() => {
    live.current = { swing, stepControl, restoreLast, goTo, busy, locked, finished, holed, exploring, levelIdx, activeControl, level, mode };
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName;
      const isRange = tag === "INPUT" && (t as HTMLInputElement).type === "range";
      // Typing in guess boxes and number boxes stays untouched.
      if ((tag === "INPUT" && !isRange) || tag === "TEXTAREA" || tag === "SELECT" || t?.isContentEditable) return;
      const L = live.current;
      const key = e.key;
      // A keydown is a user gesture: let keyboard-only players hear nudges and swings.
      sfx.unlock();
      if (key === " " || key === "Enter") {
        // A focused button keeps its native Space/Enter click.
        if (tag === "BUTTON" || tag === "A") return;
        e.preventDefault();
        if (e.repeat) return;
        if (!L.busy && !L.exploring) L.swing();
        return;
      }
      const lower = key.length === 1 ? key.toLowerCase() : key;
      switch (lower) {
        case "ArrowLeft":
        case "ArrowRight":
        case "ArrowDown":
        case "ArrowUp":
        case "[":
        case "]":
        case "{":
        case "}": {
          // A focused range input already moves itself with the arrow keys.
          if (isRange && key.startsWith("Arrow")) return;
          if (L.locked) return;
          e.preventDefault();
          const dir = key === "ArrowLeft" || key === "ArrowDown" || key === "[" || key === "{" ? -1 : 1;
          L.stepControl(L.activeControl, dir * (e.shiftKey ? 10 : 1));
          return;
        }
        case "1":
        case "2":
          setActiveControl(Number(key) - 1);
          return;
        case "z":
          L.restoreLast();
          return;
        case "n":
          if (L.finished && L.levelIdx < LEVELS.length - 1) L.goTo(L.levelIdx + 1);
          return;
        case "r":
          // The daily course has one pin per hole.
          if (L.finished && L.mode === "practice") L.goTo(L.levelIdx);
          return;
        case "e":
          if (L.finished && L.holed && !L.exploring) setHold(L.level.free[0].name);
          return;
        case "Escape":
          if (L.exploring) setHold(null);
          return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const lastShot = flight ? null : shots[shots.length - 1];
  const hc = useMemo(() => (flight ? null : hotCold(shots, target, level.radius)), [flight, shots, target, level.radius]);
  const feedback: Feedback | null =
    hc && hc.tier !== "in"
      ? {
          // An undefined shot never lands, so its callout floats over the tee it vanished from.
          at: hc.tier === "lost" ? { x: 0, y: 0 } : placeOnPlane(hc.last.landing),
          color: hc.color,
          text: hc.text,
          key: shots.length,
          ripple: hc.tier !== "lost",
        }
      : null;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl" aria-label="Golf DesCartes">
            {/* Fade "Des" and the trailing "es" so it also reads as "Golf Cart". */}
            Golf <span className="text-white/20">Des</span>Cart<span className="text-white/20">es</span>
          </h1>
          <p className="mt-1 max-w-xl text-sm text-white/50">
            Tune the controls so the point (<i>x</i>, <i>y</i>) lands in the hole. Every swing costs a
            stroke. The constants change every time you play, and the ones marked <span className="text-amber-300">?</span> stay hidden until
            the hole is over.
          </p>
        </div>
        <div className="flex items-center gap-3 font-mono text-sm text-white/60">
          <MuteButton />
          <span>
          Total <span className="text-white">{fmt(totalPlayed, 1)}</span>{" "}
          <span className="text-white/40">({relPar(totalPlayed - parPlayed)})</span>
          </span>
        </div>
      </header>

      {/* mode toggle */}
      <div className="mb-3 inline-flex rounded-lg border border-white/10 p-0.5 font-mono text-xs" role="radiogroup" aria-label="Mode">
        {(["practice", "daily"] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={mode === m}
            onClick={() => mode !== m && switchMode(m)}
            className={`rounded-md px-3 py-1 transition-colors ${
              mode === m ? "bg-emerald-400/15 text-white" : "text-white/50 hover:text-white"
            }`}
          >
            {m === "practice" ? "Practice" : `Daily · ${mode === "daily" ? today : localDate()}`}
          </button>
        ))}
      </div>

      {/* hole selector */}
      <nav className="mb-6 flex flex-wrap gap-2" aria-label="Holes">
        {LEVELS.map((l, i) => {
          const sc = viewCard[i];
          return (
            <button
              key={l.name}
              type="button"
              onClick={() => goTo(i)}
              className={`rounded-lg border px-3 py-1.5 font-mono text-xs transition-colors ${
                i === levelIdx
                  ? "border-emerald-400/60 bg-emerald-400/10 text-white"
                  : "border-white/10 text-white/50 hover:border-white/25 hover:text-white"
              }`}
            >
              {i + 1}
              {sc !== null && (
                <span className={sc <= l.par ? "ml-1.5 text-emerald-300" : "ml-1.5 text-rose-300"}>
                  {fmt(sc, 1)}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        {/* left: plane */}
        <div className={`relative ${finished && ace && !replay ? "gd-shake" : ""}`}>
          <Plane
            level={level}
            hole={target}
            shots={shots}
            flight={flight}
            onFlightDone={onFlightDone}
            onLand={onLand}
            onCup={sfx.cup}
            curve={curve}
            feedback={feedback}
            ghost={ghost}
          />
          {finished && !exploring && (
            <div className="gd-fade-in absolute inset-0 flex items-center justify-center rounded-2xl bg-black/55 backdrop-blur-[2px]">
              <div className="gd-pop-in mx-4 max-h-full overflow-y-auto rounded-2xl border border-white/10 bg-[#111] p-6 text-center shadow-xl">
                {holed ? (
                  <>
                    {newBest && (
                      <p className="mx-auto mb-2 w-fit rounded-full bg-amber-400 px-3 py-0.5 font-mono text-[11px] font-bold tracking-widest text-black uppercase">
                        New best!
                      </p>
                    )}
                    <p
                      className={`text-2xl font-bold ${
                        ace || strokes - level.par <= -3
                          ? "text-amber-300"
                          : strokes < level.par
                            ? "text-emerald-300"
                            : strokes === level.par
                              ? "text-white"
                              : "text-rose-300"
                      }`}
                    >
                      {scoreName(strokes, level.par)}
                    </p>
                    <p className="mt-1 font-mono text-sm text-white/60">
                      {fmt(strokes, 1)} strokes · par {level.par}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-2xl font-bold text-white">Picked up</p>
                    <p className="mt-1 font-mono text-sm text-white/60">
                      Out of swings. Scored {MAX_SHOTS + 2}.
                    </p>
                  </>
                )}
                {calls.length > 0 && (
                  <ul className="mt-3 space-y-0.5 font-mono text-sm text-amber-200 [perspective:400px]">
                    {calls.map((c, i) => (
                      <li key={c.label} className="gd-flip-in" style={{ animationDelay: `${200 + i * 150}ms` }}>
                        {c.label} = {fmt(c.value)}
                        {c.verdict === "exact" && <span className="ml-2 text-emerald-300">✓ called it</span>}
                        {c.verdict === "close" && <span className="ml-2 text-amber-300/80">≈ you guessed {c.raw}</span>}
                        {c.verdict === "miss" && <span className="ml-2 text-rose-300">✗ you guessed {c.raw}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {detective && (
                  <p
                    className="gd-flip-in mx-auto mt-2 w-fit rounded-full border border-emerald-300/40 px-3 py-0.5 font-mono text-[11px] text-emerald-300"
                    style={{ animationDelay: `${200 + calls.length * 150}ms` }}
                  >
                    Detective: called every {calls.length > 1 ? "?" : "constant"}
                  </p>
                )}
                <div className="mt-4 flex flex-wrap justify-center gap-3">
                  {holed && (
                    <button
                      type="button"
                      onClick={() => setHold(level.free[0].name)}
                      className="rounded-lg border border-amber-300/40 px-4 py-2 text-sm text-amber-200 hover:border-amber-300/70 hover:text-amber-100"
                    >
                      Explore curves
                    </button>
                  )}
                  {mode === "practice" && (
                    <button
                      type="button"
                      onClick={() => goTo(levelIdx)}
                      className="rounded-lg border border-white/15 px-4 py-2 text-sm text-white/70 hover:text-white"
                    >
                      New pin
                    </button>
                  )}
                  {levelIdx < LEVELS.length - 1 && (
                    <button
                      type="button"
                      onClick={() => goTo(levelIdx + 1)}
                      className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-black hover:bg-emerald-400"
                    >
                      Next hole →
                    </button>
                  )}
                </div>
                {allDone && (
                  <p className="mt-4 font-mono text-sm text-white/70">
                    {mode === "daily" ? "Daily complete" : "Round complete"}: {fmt(totalPlayed, 1)} (
                    {relPar(totalPlayed - parPlayed)}). Share it below.
                  </p>
                )}
              </div>
            </div>
          )}
          {finished && confettiCount > 0 && !reducedMotion && !replay && (
            <Confetti key={`${hole.target.x},${hole.target.y},${strokes}`} at={target} count={confettiCount} gold={ace} />
          )}
        </div>

        {/* right: controls */}
        <div className="flex min-w-0 flex-col gap-5">
          <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
            <div className="mb-4 flex items-baseline justify-between gap-4">
              <h2 className="font-mono text-sm tracking-widest text-emerald-300/90 uppercase">
                Hole {levelIdx + 1}: {level.name}
              </h2>
              <span className="font-mono text-xs text-white/40">
                par {level.par}
                {viewBest !== undefined && ` · best ${fmt(viewBest, 1)}`}
              </span>
            </div>
            <GuessContext.Provider value={guessCtx}>
              <div className="space-y-3">
                {shown.defs.map((d) => (
                  <FormulaLine key={d.name} label={d.name} e={d.expr} />
                ))}
                {/* x and y sit side by side on narrow screens when they fit; always stacked on desktop. */}
                <div className="flex flex-wrap gap-x-8 gap-y-3 lg:flex-col">
                  <FormulaLine label="x" e={shown.x} />
                  <FormulaLine label="y" e={shown.y} />
                </div>
              </div>
            </GuessContext.Provider>
            {!finished && hole.hidden.length > 0 && (
              <p className="mt-3 text-[11px] text-white/40" aria-live="polite">
                {!ghost ? (
                  <>
                    Guess every <span className="text-amber-300">?</span> (decimals, fractions or π) and a dashed amber ring shows
                    where your theory says this swing lands.
                  </>
                ) : ghostMiss !== null && ghostMiss <= level.radius ? (
                  <>Your model says this swing drops in. Swing to test it.</>
                ) : (
                  <>
                    Your model says this misses by {fmt(ghostMiss ?? 0, 1)}. Swing to test it.
                  </>
                )}
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
            <div className="space-y-4">
              {level.free.map((c, ci) => (
                <div
                  key={c.name}
                  onFocusCapture={() => setActiveControl(ci)}
                  onPointerDownCapture={() => setActiveControl(ci)}
                  className={`-ml-3 border-l-2 pl-2.5 transition-colors ${
                    activeControl === ci && !locked ? "border-emerald-400/50" : "border-transparent"
                  }`}
                >
                {c.kind === "fn" ? (
                  <div className="flex items-center gap-3" role="radiogroup" aria-label={`Choose ${c.name}`}>
                    <span className="w-5 font-mono text-lg italic text-rose-300">{c.name}</span>
                    <div className="flex flex-1 flex-wrap gap-2">
                      {c.options.map((o) => {
                        const on = settings.fns[c.name] === o;
                        return (
                          <button
                            key={o}
                            type="button"
                            role="radio"
                            aria-checked={on}
                            disabled={locked}
                            onClick={() => setSettings((s) => ({ ...s, fns: { ...s.fns, [c.name]: o } }))}
                            className={`rounded-lg border px-3 py-1 font-mono text-sm transition-colors disabled:opacity-50 ${
                              on
                                ? "border-rose-300/60 bg-rose-300/15 text-white"
                                : "border-white/10 text-white/50 hover:border-white/25 hover:text-white"
                            }`}
                          >
                            {o}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <SliderControl
                    s={c}
                    value={settings.values[c.name]}
                    disabled={locked}
                    onChange={(n) => setSettings((s) => ({ ...s, values: { ...s.values, [c.name]: n } }))}
                    onStep={(k) => stepControl(ci, k)}
                  />
                )}
                </div>
              ))}
            </div>
            {exploring && sweep && hold ? (
              <div className="mt-5 space-y-3">
                <div className="flex flex-wrap items-center gap-2 font-mono text-sm text-white/60">
                  Hold fixed:
                  {level.free.map((c) => (
                    <button
                      key={c.name}
                      type="button"
                      aria-pressed={hold === c.name}
                      onClick={() => setHold(c.name)}
                      className={`rounded-lg border px-3 py-1 italic transition-colors ${
                        hold === c.name
                          ? "border-amber-300/60 bg-amber-300/15 text-white"
                          : "border-white/10 text-white/50 hover:border-white/25 hover:text-white"
                      }`}
                    >
                      {c.name}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setHold(null)}
                    className="ml-auto rounded-lg border border-white/15 px-3 py-1 text-white/60 hover:text-white"
                  >
                    Done
                  </button>
                </div>
                <p className="font-mono text-xs text-white/50">
                  The <span className="text-amber-300">curve</span> is every landing as <i>{sweep.name}</i>{" "}
                  {sweep.kind === "fn" ? "takes each option" : "sweeps its whole range"} with <i>{hold}</i> held
                  where it is. Move <i>{hold}</i> to move the curve; move <i>{sweep.name}</i> to slide along it.
                  {curve?.current
                    ? ` Now: (${fmt(curve.current.x)}, ${fmt(curve.current.y)}).`
                    : " Now: undefined."}
                </p>
              </div>
            ) : (
            <div className="mt-5 flex items-center justify-between gap-4">
              <div className="font-mono text-sm text-white/60">
                Strokes <span className="text-white">{fmt(strokes, 1)}</span>
                <span className="text-white/35"> · swing {Math.min(shots.length + 1, MAX_SHOTS)}/{MAX_SHOTS}</span>
              </div>
              <button
                type="button"
                onClick={swing}
                disabled={busy}
                className="rounded-xl bg-emerald-500 px-6 py-2.5 font-semibold text-black transition hover:bg-emerald-400 active:scale-95 motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Swing
              </button>
            </div>
            )}
            <p className="mt-3 hidden font-mono text-[11px] text-white/30 sm:block">
              {exploring
                ? "←/→ nudge (Shift ×10) · 1/2 pick control · Esc done"
                : finished
                  ? `${levelIdx < LEVELS.length - 1 ? "N next hole" : ""}${mode === "practice" ? `${levelIdx < LEVELS.length - 1 ? " · " : ""}R new pin` : ""}${holed ? " · E explore" : ""}`
                  : "Space swing · ←/→ or [ ] nudge (Shift ×10) · 1/2 pick control · Z last swing"}
            </p>
            {lastShot && !holed && hc && (
              <div className="mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-1 font-mono text-xs text-white/50" aria-live="polite">
                <span className="font-semibold" style={{ color: hc.color }}>
                  {hc.text}
                </span>
                <span>
                  {lastShot.status === "lost"
                    ? "Undefined at those settings: the ball vanished."
                    : `Landed at (${fmt(lastShot.landing.x)}, ${fmt(lastShot.landing.y)})${
                        lastShot.status === "ob" ? ", out of bounds" : ""
                      }, ${fmt(hc.dist ?? NaN)} from the pin.`}
                </span>
                {hc.delta !== null &&
                  (Math.abs(hc.delta) < DELTA_EPS ? (
                    <span className="rounded bg-white/5 px-1.5 py-0.5 text-white/45">same distance</span>
                  ) : hc.delta < 0 ? (
                    <span className="rounded bg-emerald-400/10 px-1.5 py-0.5 text-emerald-300">↓ {fmt(-hc.delta, 1)} closer</span>
                  ) : (
                    <span className="rounded bg-rose-400/10 px-1.5 py-0.5 text-rose-300">↑ {fmt(hc.delta, 1)} farther</span>
                  ))}
              </div>
            )}
          </div>

              {listShots.length > 0 && (
                <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4">
                  <h3 className="mb-2 font-mono text-xs tracking-widest text-white/40 uppercase">Swings</h3>
                  <ul className="max-h-56 space-y-1 overflow-y-auto font-mono text-xs">
                    {listShots.map((s, i) => (
                      <li key={i}>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setSettings({ values: { ...s.settings.values }, fns: { ...s.settings.fns } })}
                          title="Restore these settings"
                          className="w-full text-left text-white/60 hover:text-white disabled:hover:text-white/60"
                        >
                          {i + 1}. {describeSettings(level, s.settings)}
                          <span className="text-white/35">
                            {" → "}
                            {s.status === "lost" ? "undefined" : `(${fmt(s.landing.x, 1)}, ${fmt(s.landing.y, 1)})`}
                          </span>
                          {i > 0 && <SwingDelta level={level} prev={listShots[i - 1]} cur={s} />}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
        </div>
      </div>

      {/* Round summary and share grid: full width below the plane, never squeezed into the overlay. */}
      {allDone && (
        <section
          aria-label={mode === "daily" ? "Daily course result" : "Round result"}
          className="mt-6 flex flex-col items-center rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-center"
        >
          <p className="font-mono text-sm text-white/70">
            {mode === "daily" ? "Daily complete" : "Round complete"}: {fmt(totalPlayed, 1)} ({relPar(totalPlayed - parPlayed)})
          </p>
          <ShareButton text={viewShare} />
          {mode === "daily" && <NextCourse date={today} onReady={() => switchMode("daily")} />}
        </section>
      )}
    </div>
  );
}
