"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { evaluate, evaluateDefs, precedence, toText, type Expr } from "./expr";
import { LEVELS, PLANE, computeShot, generateHole, type Hole, type Level } from "./levels";

const PEEK_COST = 0.5;
const MAX_SHOTS = 10;
const FLIGHT_MS = 900;

type Point = { y: number; z: number };
type Shot = { values: Record<string, number>; landing: Point; status: "ok" | "in" | "ob" | "lost" };
type Peek = { label: string; value: number };

function initValues(level: Level) {
  return Object.fromEntries(level.free.map((s) => [s.name, Math.min(s.max, Math.max(s.min, 0))]));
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

/* ---------------- Formula rendering with peekable components ---------------- */

type FormulaProps = {
  e: Expr;
  path: string;
  isRoot: boolean;
  hover: string | null;
  setHover: (p: string | null) => void;
  onPeek: (e: Expr) => void;
  disabled: boolean;
};

function Formula(props: FormulaProps) {
  const { e, path, isRoot, hover, setHover, onPeek, disabled } = props;
  const child = (c: Expr, suffix: string, paren: boolean) => {
    const inner = <Formula {...props} e={c} path={path + suffix} isRoot={false} />;
    return paren ? <>({inner})</> : inner;
  };

  let body: React.ReactNode;
  switch (e.kind) {
    case "num":
      body = <span className="text-amber-300/90">{e.value < 0 ? `(−${-e.value})` : e.value}</span>;
      break;
    case "var":
      body = <span className="italic text-sky-300">{e.name}</span>;
      break;
    case "neg":
      body = <>−{child(e.arg, "n", precedence(e.arg) < 3)}</>;
      break;
    case "fn":
      body = (
        <>
          <span className="text-violet-300">{e.fn}</span>({child(e.arg, "a", false)})
        </>
      );
      break;
    case "bin": {
      const p = precedence(e);
      const lp = precedence(e.left) < p || (e.op === "^" && precedence(e.left) <= p);
      const rp = e.op !== "^" && (precedence(e.right) < p || (e.op !== "+" && e.op !== "*" && precedence(e.right) === p));
      if (e.op === "^") {
        body = (
          <>
            {child(e.left, "l", lp)}
            <sup className="text-[0.7em]">{child(e.right, "r", false)}</sup>
          </>
        );
      } else {
        const sym = e.op === "*" ? "·" : e.op === "-" ? "−" : e.op;
        body = (
          <>
            {child(e.left, "l", lp)}
            <span className="mx-1 text-white/50">{sym}</span>
            {child(e.right, "r", rp)}
          </>
        );
      }
    }
  }

  const peekable = !isRoot && e.kind !== "num" && e.kind !== "var";
  if (!peekable) return <span>{body}</span>;

  const active = hover === path;
  return (
    <span
      role="button"
      tabIndex={disabled ? -1 : 0}
      title={`Peek at ${toText(e)} (+${PEEK_COST} stroke)`}
      onMouseOver={(ev) => {
        ev.stopPropagation();
        setHover(path);
      }}
      onClick={(ev) => {
        ev.stopPropagation();
        if (!disabled) onPeek(e);
      }}
      onKeyDown={(ev) => {
        if ((ev.key === "Enter" || ev.key === " ") && !disabled) {
          ev.preventDefault();
          ev.stopPropagation();
          onPeek(e);
        }
      }}
      className={`cursor-pointer rounded px-0.5 transition-colors ${
        active ? "bg-emerald-400/20 outline outline-1 outline-emerald-400/60" : "bg-white/[0.04]"
      }`}
    >
      {body}
    </span>
  );
}

function FormulaLine({
  label,
  e,
  id,
  hover,
  setHover,
  onPeek,
  disabled,
  peekRoot = false,
}: {
  label: string;
  e: Expr;
  id: string;
  hover: string | null;
  setHover: (p: string | null) => void;
  onPeek: (e: Expr, label?: string) => void;
  disabled: boolean;
  peekRoot?: boolean;
}) {
  const rootActive = peekRoot && hover === id + ":root";
  return (
    <div
      className="flex flex-wrap items-baseline gap-x-2 font-mono text-base sm:text-lg"
      onMouseLeave={() => setHover(null)}
    >
      {peekRoot ? (
        <button
          type="button"
          disabled={disabled}
          onMouseOver={() => setHover(id + ":root")}
          onClick={() => onPeek(e, label)}
          title={`Peek at ${label} (+${PEEK_COST} stroke)`}
          className={`rounded px-1 italic text-emerald-300 transition-colors ${
            rootActive ? "bg-emerald-400/20 outline outline-1 outline-emerald-400/60" : ""
          }`}
        >
          {label}
        </button>
      ) : (
        <span className="px-1 italic text-white">{label}</span>
      )}
      <span className="text-white/40">=</span>
      <span className="break-words">
        <Formula
          e={e}
          path={id}
          isRoot
          hover={hover}
          setHover={setHover}
          onPeek={(x) => onPeek(x)}
          disabled={disabled}
        />
      </span>
    </div>
  );
}

/* ---------------- The y–z plane ---------------- */

type Flight = { from: Point; to: Point };

function clampToPlane(p: Point): Point {
  const lim = PLANE - 0.3;
  if (!Number.isFinite(p.y) || !Number.isFinite(p.z)) return { y: 0, z: 0 };
  const m = Math.max(Math.abs(p.y), Math.abs(p.z));
  if (m <= lim) return p;
  return { y: (p.y / m) * lim, z: (p.z / m) * lim };
}

function Plane({
  level,
  hole,
  shots,
  flight,
  onFlightDone,
}: {
  level: Level;
  hole: Point;
  shots: Shot[];
  flight: Flight | null;
  onFlightDone: () => void;
}) {
  const [progress, setProgress] = useState(0);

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
        <text key={`ty${i}`} x={i} y={0.75} fontSize={0.55} textAnchor="middle" fill="rgba(255,255,255,0.35)">{i}</text>,
        <text key={`tz${i}`} x={-0.35} y={-i + 0.2} fontSize={0.55} textAnchor="end" fill="rgba(255,255,255,0.35)">{i}</text>,
      );
    }
  }

  let ball: React.ReactNode = null;
  if (flight) {
    const t = progress;
    const ease = 1 - Math.pow(1 - t, 2);
    const to = clampToPlane(flight.to);
    const gy = flight.from.y + (to.y - flight.from.y) * ease;
    const gz = flight.from.z + (to.z - flight.from.z) * ease;
    const height = Math.sin(Math.PI * t);
    ball = (
      <g>
        <ellipse cx={gy} cy={-gz} rx={0.3 + height * 0.2} ry={0.18 + height * 0.1} fill="rgba(0,0,0,0.45)" />
        <circle cx={gy} cy={-gz - height * 2.2} r={0.28 + height * 0.25} fill="#fff" stroke="rgba(0,0,0,0.3)" strokeWidth={0.04} />
      </g>
    );
  }

  const settled = flight ? shots.slice(0, -1) : shots;
  const last = settled[settled.length - 1];

  return (
    <svg
      viewBox={`${-PLANE - 0.5} ${-PLANE - 0.5} ${2 * PLANE + 1} ${2 * PLANE + 1}`}
      className="aspect-square w-full rounded-2xl border border-white/10 bg-[#0d1f17]"
      role="img"
      aria-label={`The y–z plane. The hole is a circle of radius ${level.radius}.`}
    >
      <defs>
        <radialGradient id="green" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#2f7a4d" stopOpacity={0.9} />
          <stop offset="100%" stopColor="#1f5a37" stopOpacity={0.6} />
        </radialGradient>
      </defs>
      {grid}
      <text x={PLANE + 0.1} y={-0.25} fontSize={0.7} textAnchor="end" fill="rgba(255,255,255,0.6)" fontStyle="italic">y</text>
      <text x={0.3} y={-PLANE + 0.5} fontSize={0.7} fill="rgba(255,255,255,0.6)" fontStyle="italic">z</text>

      {/* green + hole */}
      <circle cx={hole.y} cy={-hole.z} r={level.radius * 2.6} fill="url(#green)" />
      <circle cx={hole.y} cy={-hole.z} r={level.radius} fill="#07130c" stroke="#a7f3d0" strokeWidth={0.06} />
      <line x1={hole.y} y1={-hole.z} x2={hole.y} y2={-hole.z - 3} stroke="#e5e7eb" strokeWidth={0.07} />
      <path d={`M ${hole.y} ${-hole.z - 3} l 1.3 0.45 l -1.3 0.45 z`} fill="#f43f5e" />

      {/* tee */}
      <rect x={-0.25} y={-0.25} width={0.5} height={0.5} fill="none" stroke="rgba(255,255,255,0.4)" strokeWidth={0.05} transform="rotate(45)" />

      {/* previous shots */}
      {settled.map((s, i) => {
        const p = clampToPlane(s.landing);
        const isLast = s === last;
        if (s.status === "lost") return null;
        return (
          <g key={i} opacity={isLast ? 1 : 0.45}>
            <circle cx={p.y} cy={-p.z} r={isLast ? 0.28 : 0.2} fill={s.status === "in" ? "#fff" : s.status === "ob" ? "#fb7185" : "#e5e7eb"} />
            <text x={p.y + 0.4} y={-p.z - 0.3} fontSize={0.5} fill="rgba(255,255,255,0.7)">
              {s.status === "ob" ? `${i + 1} OB` : i + 1}
            </text>
          </g>
        );
      })}
      {ball}
    </svg>
  );
}

/* ---------------- Best-score persistence (per-viewer convenience) ---------------- */

const STORE_KEY = "function-golf-best-v2";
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

function FunctionGolf() {
  const [levelIdx, setLevelIdx] = useState(0);
  const [hole, setHole] = useState<Hole>(() => generateHole(LEVELS[0]));
  const level = hole.level;
  const target = hole.target;

  const [values, setValues] = useState<Record<string, number>>(() => initValues(LEVELS[0]));
  const [shots, setShots] = useState<Shot[]>([]);
  const [peeks, setPeeks] = useState<Peek[]>([]);
  const [flight, setFlight] = useState<Flight | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [card, setCard] = useState<(number | null)[]>(() => LEVELS.map(() => null));
  const bestRaw = useSyncExternalStore(subscribeBest, readBestRaw, () => "{}");
  const best = useMemo(() => parseBest(bestRaw), [bestRaw]);

  const strokes = shots.length + peeks.length * PEEK_COST;
  const holed = shots.some((s) => s.status === "in");
  const outOfShots = !holed && shots.length >= MAX_SHOTS;
  const finished = (holed || outOfShots) && !flight;
  const busy = !!flight || holed || outOfShots;

  const goTo = useCallback((idx: number) => {
    setLevelIdx(idx);
    setHole(generateHole(LEVELS[idx]));
    setValues(initValues(LEVELS[idx]));
    setShots([]);
    setPeeks([]);
    setFlight(null);
    setHover(null);
  }, []);

  const swing = () => {
    if (busy) return;
    const { y, z } = computeShot(hole, values);
    let status: Shot["status"] = "ok";
    if (!Number.isFinite(y) || !Number.isFinite(z)) status = "lost";
    else if (Math.hypot(y - target.y, z - target.z) <= level.radius) status = "in";
    else if (Math.abs(y) > PLANE || Math.abs(z) > PLANE) status = "ob";
    setShots((s) => [...s, { values: { ...values }, landing: { y, z }, status }]);
    setFlight({ from: { y: 0, z: 0 }, to: { y, z } });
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

  const peek = (e: Expr, label?: string) => {
    if (busy) return;
    const env = evaluateDefs(hole.defs, values);
    setPeeks((p) => [{ label: label ?? toText(e), value: evaluate(e, env) }, ...p]);
  };

  const totalPlayed = card.reduce<number>((a, v) => a + (v ?? 0), 0);
  const parPlayed = card.reduce<number>((a, v, i) => a + (v === null ? 0 : LEVELS[i].par), 0);
  const allDone = card.every((v) => v !== null);
  const lastShot = flight ? null : shots[shots.length - 1];

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">Function Golf</h1>
          <p className="mt-1 max-w-xl text-sm text-white/50">
            Tune the variables so the point (<i>y</i>, <i>z</i>) lands in the hole. Every swing costs a
            stroke. Click any piece of a formula to peek at its current value for half a stroke. Each hole has exactly one perfect setting of its two sliders, and the constants change every time you play.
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
          <Plane level={level} hole={target} shots={shots} flight={flight} onFlightDone={onFlightDone} />
          {finished && (
            <div className="absolute inset-0 flex items-center justify-center rounded-2xl bg-black/55 backdrop-blur-[2px]">
              <div className="mx-4 rounded-2xl border border-white/10 bg-[#111] p-6 text-center shadow-xl">
                {holed ? (
                  <>
                    <p className="text-2xl font-bold text-white">{scoreName(strokes, level.par)}</p>
                    <p className="mt-1 font-mono text-sm text-white/60">
                      {fmt(strokes, 1)} strokes · par {level.par}
                      {peeks.length > 0 && ` · ${peeks.length} peek${peeks.length > 1 ? "s" : ""}`}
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
                <div className="mt-4 flex justify-center gap-3">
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
            <div className="mb-1 flex items-baseline justify-between gap-4">
              <h2 className="font-mono text-sm tracking-widest text-emerald-300/90 uppercase">
                Hole {levelIdx + 1}: {level.name}
              </h2>
              <span className="font-mono text-xs text-white/40">
                par {level.par}
                {best[levelIdx] !== undefined && ` · best ${fmt(best[levelIdx], 1)}`}
              </span>
            </div>
            <p className="mb-4 text-sm text-white/45">{level.blurb}</p>

            <div className="space-y-2">
              {hole.defs.map((d) => (
                <FormulaLine
                  key={d.name}
                  id={`def-${d.name}`}
                  label={d.name}
                  e={d.expr}
                  hover={hover}
                  setHover={setHover}
                  onPeek={peek}
                  disabled={busy}
                  peekRoot
                />
              ))}
              <FormulaLine id="y" label="y" e={hole.y} hover={hover} setHover={setHover} onPeek={peek} disabled={busy} />
              <FormulaLine id="z" label="z" e={hole.z} hover={hover} setHover={setHover} onPeek={peek} disabled={busy} />
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
            <div className="space-y-4">
              {level.free.map((s) => (
                <label key={s.name} className="flex items-center gap-3">
                  <span className="w-5 font-mono text-lg italic text-sky-300">{s.name}</span>
                  <input
                    type="range"
                    min={s.min}
                    max={s.max}
                    step={s.step}
                    value={values[s.name]}
                    disabled={busy}
                    onChange={(e) => setValues((v) => ({ ...v, [s.name]: Number(e.target.value) }))}
                    className="h-2 flex-1 cursor-pointer accent-emerald-400 disabled:opacity-50"
                  />
                  <input
                    type="number"
                    min={s.min}
                    max={s.max}
                    step={s.step}
                    value={values[s.name]}
                    disabled={busy}
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      if (Number.isFinite(n))
                        setValues((v) => ({ ...v, [s.name]: Math.min(s.max, Math.max(s.min, n)) }));
                    }}
                    className="w-20 rounded-md border border-white/10 bg-black/40 px-2 py-1 text-right font-mono text-sm text-white disabled:opacity-50"
                    aria-label={`${s.name} value`}
                  />
                </label>
              ))}
            </div>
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
            {lastShot && !holed && (
              <p className="mt-3 font-mono text-xs text-white/50">
                {lastShot.status === "lost"
                  ? "Lost ball: a function was undefined at those settings."
                  : `Landed at (${fmt(lastShot.landing.y)}, ${fmt(lastShot.landing.z)})${
                      lastShot.status === "ob" ? ", out of bounds" : ""
                    }, ${fmt(Math.hypot(lastShot.landing.y - target.y, lastShot.landing.z - target.z))} from the pin.`}
              </p>
            )}
          </div>

          {(peeks.length > 0 || shots.length > 0) && (
            <div className="grid gap-5 sm:grid-cols-2">
              <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4">
                <h3 className="mb-2 font-mono text-xs tracking-widest text-white/40 uppercase">Peeks</h3>
                {peeks.length === 0 ? (
                  <p className="text-xs text-white/30">Click a shaded part of a formula.</p>
                ) : (
                  <ul className="max-h-40 space-y-1 overflow-y-auto font-mono text-xs">
                    {peeks.map((p, i) => (
                      <li key={peeks.length - i} className="flex justify-between gap-2 text-white/70">
                        <span className="truncate">{p.label}</span>
                        <span className="text-emerald-300">{fmt(p.value, 3)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4">
                <h3 className="mb-2 font-mono text-xs tracking-widest text-white/40 uppercase">Swings</h3>
                <ul className="max-h-40 space-y-1 overflow-y-auto font-mono text-xs">
                  {shots.map((s, i) => (
                    <li key={i}>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setValues({ ...s.values })}
                        title="Restore these settings"
                        className="w-full text-left text-white/60 hover:text-white disabled:hover:text-white/60"
                      >
                        {i + 1}.{" "}
                        {level.free.map((sl) => `${sl.name}=${fmt(s.values[sl.name])}`).join(" ")}
                        <span className="text-white/35">
                          {" → "}
                          {s.status === "lost" ? "lost" : `(${fmt(s.landing.y, 1)}, ${fmt(s.landing.z, 1)})`}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
