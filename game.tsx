"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { CONSTANTS, precedence, type Expr } from "./expr";
import {
  CURVE_LIMIT, LEVELS, PLANE, computeShot, exploreCurve, generateHole,
  type Curve, type Hole, type Level, type Settings, type Slider,
} from "./levels";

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

/** Scratchpad guesses for hidden constants, keyed by label. Purely for the player's notes. */
const GuessContext = createContext<{ guesses: Record<string, string>; setGuess: (label: string, v: string) => void }>({
  guesses: {},
  setGuess: () => {},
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
      inputMode="decimal"
      value={guesses[label] ?? ""}
      onChange={(ev) => setGuess(label, ev.target.value)}
      placeholder="guess"
      aria-label={`Your guess for ${label}`}
      className="block w-12 rounded border border-white/10 bg-black/40 px-1 py-0.5 text-center font-mono text-[11px] text-white placeholder:text-white/20"
    />
  );
}

function GuessNote({ label }: { label: string }) {
  const guess = useContext(GuessContext).guesses[label]?.trim();
  return guess ? <span className="font-mono text-[11px] text-white/40">guess {guess}</span> : null;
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

/** `lost`: the shot was undefined (e.g. a divide by zero), so the ball just fades away. */
type Flight = { from: Point; to: Point; lost: boolean };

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
  curve,
}: {
  level: Level;
  hole: Point;
  shots: Shot[];
  flight: Flight | null;
  onFlightDone: () => void;
  curve?: Curve | null;
}) {
  const [progress, setProgress] = useState(0);
  // Hovering (or tapping) any landed ball labels every ball with its settings.
  const [showTips, setShowTips] = useState(false);

  useEffect(() => {
    if (!flight) return;
    let raf = 0;
    const start = performance.now();
    const loop = () => {
      const t = (performance.now() - start) / FLIGHT_MS;
      if (t >= 1) {
        setProgress(0);
        onFlightDone();
        return;
      }
      setProgress(t);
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
  if (flight) {
    const t = progress;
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
      <line x1={hole.x} y1={-hole.y} x2={hole.x} y2={-hole.y - 3} stroke="#e5e7eb" strokeWidth={0.07} />
      <path d={`M ${hole.x} ${-hole.y - 3} l 1.3 0.45 l -1.3 0.45 z`} fill="#f43f5e" />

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
            <circle cx={p.x} cy={-p.y} r={isLast ? 0.28 : 0.2} fill={s.status === "in" ? "#fff" : s.status === "ob" ? "#fb7185" : "#e5e7eb"} />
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
      {curve && <CurveLayer curve={curve} />}
      {tips}
      {ball}
    </svg>
  );
}

/* ---------------- Best-score persistence (per-viewer convenience) ---------------- */

const STORE_KEY = "function-golf-best-v3";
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

function SliderControl({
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
  return (
    <label className="flex items-center gap-3">
      <span className="w-5 font-mono text-lg italic text-sky-300">{s.name}</span>
      <input
        type="range"
        min={s.min}
        max={s.max}
        step={s.step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-2 flex-1 cursor-pointer accent-emerald-400 disabled:opacity-50"
      />
      <NumberBox s={s} value={value} disabled={disabled} onChange={onChange} />
    </label>
  );
}

function FunctionGolf() {
  const [levelIdx, setLevelIdx] = useState(0);
  const [hole, setHole] = useState<Hole>(() => generateHole(LEVELS[0]));
  const level = hole.level;
  const target = hole.target;

  const [settings, setSettings] = useState<Settings>(() => initSettings(LEVELS[0]));
  const [shots, setShots] = useState<Shot[]>([]);
  const [guesses, setGuesses] = useState<Record<string, string>>({});
  const guessCtx = useMemo(
    () => ({ guesses, setGuess: (label: string, v: string) => setGuesses((g) => ({ ...g, [label]: v })) }),
    [guesses],
  );
  const [flight, setFlight] = useState<Flight | null>(null);
  /** Explore mode (unlocked by sinking the ball): which control is held fixed. */
  const [hold, setHold] = useState<string | null>(null);
  const [card, setCard] = useState<(number | null)[]>(() => LEVELS.map(() => null));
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

  const goTo = useCallback((idx: number) => {
    setLevelIdx(idx);
    setHole(generateHole(LEVELS[idx]));
    setSettings(initSettings(LEVELS[idx]));
    setShots([]);
    setGuesses({});
    setFlight(null);
    setHold(null);
  }, []);

  const swing = () => {
    if (busy) return;
    const { x, y } = computeShot(hole, settings);
    let status: Shot["status"] = "ok";
    if (!Number.isFinite(x) || !Number.isFinite(y)) status = "lost";
    else if (Math.hypot(x - target.x, y - target.y) <= level.radius) status = "in";
    else if (Math.abs(x) > PLANE || Math.abs(y) > PLANE) status = "ob";
    const snapshot = { values: { ...settings.values }, fns: { ...settings.fns } };
    setShots((s) => [...s, { settings: snapshot, landing: { x, y }, status }]);
    setFlight({
      from: { x: 0, y: 0 },
      to: { x, y },
      lost: status === "lost",
    });
    const nShots = shots.length + 1;
    if (status === "in" || nShots >= MAX_SHOTS) {
      const score = status === "in" ? strokes + 1 : MAX_SHOTS + 2;
      setCard((c) => c.map((v, i) => (i === levelIdx ? score : v)));
      if (status === "in" && (best[levelIdx] === undefined || score < best[levelIdx])) {
        saveBest({ ...best, [levelIdx]: score });
      }
    }
  };

  const onFlightDone = () => setFlight(null);

  const totalPlayed = card.reduce<number>((a, v) => a + (v ?? 0), 0);
  const parPlayed = card.reduce<number>((a, v, i) => a + (v === null ? 0 : LEVELS[i].par), 0);
  const allDone = card.every((v) => v !== null);
  const lastShot = flight ? null : shots[shots.length - 1];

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
            stroke. Each hole has exactly one perfect setting of its two controls. The constants change
            every time you play, and the ones marked <span className="text-amber-300">?</span> stay hidden until
            the hole is over.
          </p>
        </div>
        <div className="font-mono text-sm text-white/60">
          Total <span className="text-white">{fmt(totalPlayed, 1)}</span>{" "}
          <span className="text-white/40">({relPar(totalPlayed - parPlayed)})</span>
        </div>
      </header>

      {/* hole selector */}
      <nav className="mb-6 flex flex-wrap gap-2" aria-label="Holes">
        {LEVELS.map((l, i) => {
          const sc = card[i];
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
        <div className="relative">
          <Plane level={level} hole={target} shots={shots} flight={flight} onFlightDone={onFlightDone} curve={curve} />
          {finished && !exploring && (
            <div className="absolute inset-0 flex items-center justify-center rounded-2xl bg-black/55 backdrop-blur-[2px]">
              <div className="mx-4 rounded-2xl border border-white/10 bg-[#111] p-6 text-center shadow-xl">
                {holed ? (
                  <>
                    <p className="text-2xl font-bold text-white">{scoreName(strokes, level.par)}</p>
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
                {hole.hidden.length > 0 && (
                  <p className="mt-3 font-mono text-sm text-amber-200">
                    {hole.hidden.map((h) => `${h.label} = ${fmt(h.value)}`).join(" · ")}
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
                  <button
                    type="button"
                    onClick={() => goTo(levelIdx)}
                    className="rounded-lg border border-white/15 px-4 py-2 text-sm text-white/70 hover:text-white"
                  >
                    New pin
                  </button>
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
                    Round complete: {fmt(totalPlayed, 1)} ({relPar(totalPlayed - parPlayed)})
                  </p>
                )}
              </div>
            </div>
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
                {best[levelIdx] !== undefined && ` · best ${fmt(best[levelIdx], 1)}`}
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
          </div>

          <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
            <div className="space-y-4">
              {level.free.map((c) =>
                c.kind === "fn" ? (
                  <div key={c.name} className="flex items-center gap-3" role="radiogroup" aria-label={`Choose ${c.name}`}>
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
                    key={c.name}
                    s={c}
                    value={settings.values[c.name]}
                    disabled={locked}
                    onChange={(n) => setSettings((s) => ({ ...s, values: { ...s.values, [c.name]: n } }))}
                  />
                ),
              )}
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
                className="rounded-xl bg-emerald-500 px-6 py-2.5 font-semibold text-black transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Swing
              </button>
            </div>
            )}
            {lastShot && !holed && (
              <p className="mt-3 font-mono text-xs text-white/50">
                {lastShot.status === "lost"
                  ? "Undefined at those settings: the ball vanished."
                  : `Landed at (${fmt(lastShot.landing.x)}, ${fmt(lastShot.landing.y)})${
                      lastShot.status === "ob" ? ", out of bounds" : ""
                    }, ${fmt(Math.hypot(lastShot.landing.x - target.x, lastShot.landing.y - target.y))} from the pin.`}
              </p>
            )}
          </div>

              {shots.length > 0 && (
                <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4">
                  <h3 className="mb-2 font-mono text-xs tracking-widest text-white/40 uppercase">Swings</h3>
                  <ul className="max-h-40 space-y-1 overflow-y-auto font-mono text-xs">
                    {shots.map((s, i) => (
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
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
        </div>
      </div>
    </div>
  );
}
