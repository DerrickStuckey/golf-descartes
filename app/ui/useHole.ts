"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { evaluate, evaluateDefs, type Expr } from "../expr";
import { PLANE, computeShot, exploreCurve, nudge, substitute, type Hole, type Settings } from "../levels";
import * as sfx from "../sfx";
import { MAX_SHOTS, type Flight, initSettings, PICKED_UP, prefersReducedMotion, settleMs } from "../types";
import type { Contact, FlightShot, Point } from "../engine/types";
import type { Hazard } from "../engine/hazards";
import { resolveFlight } from "../engine/hazards";
import { compiledOf, samplePath, TEE } from "../engine/flight";
import { landingHole, type FlightHole } from "../engine/generate";
import { pinFor, pinRuleText } from "../engine/pins";
import { ghostPathOf, mirrorFlagAt, pathUntil } from "./FlightLayer";
import { placeOnPlane, type Feedback } from "./Plane";
import { LIP_FACTOR, hotCold } from "./feedback";
import { parseGuess, withGuesses, guessVerdict } from "./guess";

/**
 * One hole's state machine: controls, swings, guesses, the ball in the air, explore mode,
 * the theory ghost and hot/cold feedback. The caller (HoleView) remounts it per hole (by
 * `key`), so every piece of state starts fresh from `initial`.
 *
 * Classic holes resolve a swing with computeShot and the classic status rules, unchanged.
 * Flight holes (level.flight) sample the parametric path and resolve it against the
 * hazards: a tree or wall stops the ball at the contact point (the shot counts) and water
 * costs a penalty stroke. Every swing starts from the tee.
 */

export type HoleSnapshot = { settings: Settings; shots: FlightShot[]; guesses: Record<string, string> };

/** What a swing did, reported to the shell at swing time (before the ball lands). */
export type SwingReport = {
  shot: FlightShot;
  shots: FlightShot[];
  /** Strokes including penalties, after this swing. */
  strokes: number;
  ended: boolean;
  /** Final score if this swing ended the hole, else null. */
  score: number | null;
  /** Every hidden constant was called exactly (only meaningful when ended). */
  called: boolean;
  guesses: Record<string, string>;
};

export type UseHoleOpts = {
  initial?: Partial<HoleSnapshot> & {
    /** The hole was reopened already finished: no fanfare, confetti or shake. */
    replay?: boolean;
  };
  /** Every swing, at swing time. Storage can be written here; the result shows only after landing. */
  onSwing?: (r: SwingReport) => void;
  /** The swing that ends the hole (also reported to onSwing first). */
  onFinish?: (r: SwingReport) => void;
  /** The ball has come to rest (flight and settle animation over). */
  onFlightDone?: () => void;
  /** Persist guesses (debounced while typing; flushed when the hole unmounts). */
  persistGuesses?: (g: Record<string, string>) => void;
  /** Keyboard N / R targets (absent: the key does nothing). */
  onNext?: () => void;
  onNewPin?: () => void;
  /** Written after every commit, so the shell can park this hole (e.g. switching modes). */
  stateRef?: MutableRefObject<HoleSnapshot | null>;
  /**
   * Which control the nudge keys start on (read when the hole mounts), and a report of
   * every change: the shell keeps it, so the choice carries over to the next hole, pin or mode.
   */
  initialActiveControl?: number;
  onActiveControl?: (idx: number) => void;
  /**
   * Controlled guesses (the Grand Tour keeps them in its run state, with the Notebook's
   * bag guesses merged in). `locked` labels show their guess pencilled in, not as a box;
   * `colors` tints a label's chip. Absent: the hole keeps its own guesses.
   */
  guessState?: {
    guesses: Record<string, string>;
    setGuess: (label: string, v: string) => void;
    locked?: Record<string, boolean>;
    colors?: Record<string, string>;
  };
  /**
   * Labels that stay masked even once the hole is over (the Tour's Bag constants, which
   * are revealed only at the end of the run): never in `truth`, `calls` or the shown formula.
   */
  veiled?: readonly string[];
  /** The player picked the hole up (the Tour): the hole is over without sinking. */
  pickedUp?: boolean;
  /**
   * No explore mode after sinking (the Tour: sweeping landings after the hole would give
   * away Bag constants that later holes still hide).
   */
  noExplore?: boolean;
};

/** A mirror flag closer than this to the shot's own landing adds nothing and is not drawn. */
const MIRROR_MIN_GAP = 0.75;

const copySettings = (s: Settings): Settings => ({ values: { ...s.values }, fns: { ...s.fns } });
const finite = (p: Point) => Number.isFinite(p.x) && Number.isFinite(p.y);

export const isFlightHole = (hole: Hole): hole is FlightHole => !!hole.level.flight && Array.isArray((hole as FlightHole).hazards);

/** Classic swing: computeShot and today's status rules, exactly. */
function classicShot(hole: Hole, settings: Settings): FlightShot {
  const { x, y } = computeShot(hole, settings);
  let status: FlightShot["status"] = "ok";
  if (!Number.isFinite(x) || !Number.isFinite(y)) status = "lost";
  else if (Math.hypot(x - hole.target.x, y - hole.target.y) <= hole.level.radius) status = "in";
  else if (Math.abs(x) > PLANE || Math.abs(y) > PLANE) status = "ob";
  return { settings: copySettings(settings), landing: { x, y }, status };
}

/**
 * Flight swing: sample the route from the tee, then resolve it against the hazards and
 * `target` (the hole's target, or this stroke's pin on a moving-pin hole).
 */
function flightShot(hole: FlightHole, settings: Settings, target: Point = hole.target): FlightShot {
  const path = samplePath(hole, settings, {}, { flight: true });
  const r = resolveFlight(path, hole.hazards, target, hole.level.radius);
  const shot: FlightShot = { settings: copySettings(settings), landing: { x: r.rest.x, y: r.rest.y }, status: r.status, path };
  if (r.contact) {
    // The engine finds the contact on the chord between two samples; report the point on
    // the true curve at that t, so (x, y, t) is an exact clue to the formulas. Fall back to
    // the chord point if the curve is undefined there.
    const t = r.contact.t;
    const p = compiledOf(hole)(settings.values, settings.fns, { t });
    const at = finite(p) ? p : r.contact.at;
    shot.contact = { at, t, kind: r.contact.hazard.kind };
    shot.landing = { x: at.x, y: at.y };
  }
  if (r.penalty) shot.penalty = r.penalty;
  return shot;
}

export const strokesOf = (shots: FlightShot[]) => shots.reduce((a, s) => a + 1 + (s.penalty ?? 0), 0);

export function useHole(hole: Hole, opts: UseHoleOpts = {}) {
  const { initial, onSwing, onFinish, onFlightDone: onRest, persistGuesses, onNext, onNewPin, stateRef, initialActiveControl, onActiveControl } = opts;
  const { guessState, veiled, pickedUp = false, noExplore = false } = opts;
  const level = hole.level;
  const flightHole = isFlightHole(hole) ? hole : null;
  /** Moving pin (boss holes): stroke k aims at pins[k]. */
  const pins = flightHole?.pins?.length ? flightHole.pins : undefined;
  const hazards: Hazard[] | undefined = flightHole?.hazards;

  const [settings, setSettings] = useState<Settings>(() =>
    initial?.settings ? copySettings(initial.settings) : initSettings(level),
  );
  const [shots, setShots] = useState<FlightShot[]>(() => initial?.shots ?? []);
  const [ownGuesses, setGuesses] = useState<Record<string, string>>(() => initial?.guesses ?? {});
  const guesses = guessState?.guesses ?? ownGuesses;
  const setGuessExt = guessState?.setGuess;
  const guessLocked = guessState?.locked;
  const guessColors = guessState?.colors;
  const veiledKey = veiled?.join("|") ?? "";
  const isVeiled = useCallback((label: string) => !!veiledKey && veiledKey.split("|").includes(label), [veiledKey]);
  const [replay] = useState(() => !!initial?.replay);
  const [flight, setFlight] = useState<Flight | null>(null);
  /** Explore mode (unlocked by sinking the ball): which control is held fixed. */
  const [hold, setHold] = useState<string | null>(null);

  // The pin in play: the one the ball in the air was aimed at, the one it sank in, or the
  // one the next stroke aims at. Fixed-pin holes always use hole.target.
  const holedAt = shots.findIndex((s) => s.status === "in");
  const pinIndex = !pins ? 0 : holedAt >= 0 ? holedAt : flight ? shots.length - 1 : Math.min(shots.length, pins.length - 1);
  const target = pins ? pinFor(pins, pinIndex) : hole.target;
  /** Where the pin goes after the next stroke (a faint flag), while the hole is in play. */
  const nextPin = pins && !flight && holedAt < 0 && shots.length < MAX_SHOTS - 1 ? (pins[pinIndex + 1] ?? null) : null;
  const pinRule = pins ? pinRuleText(level) : null;

  const holeOver = (shots.some((s) => s.status === "in") || shots.length >= MAX_SHOTS || pickedUp) && !flight;
  const guessCtx = useMemo(
    () => ({
      guesses,
      setGuess: setGuessExt ?? ((label: string, v: string) => setGuesses((g) => ({ ...g, [label]: v }))),
      // Only ever filled once the hole is over, so nothing can leak the hidden values early.
      // Veiled labels (the Tour's Bag) are never filled here.
      truth: holeOver ? Object.fromEntries(hole.hidden.filter((h) => !isVeiled(h.label)).map((h) => [h.label, h.value])) : {},
      ...(guessLocked ? { locked: guessLocked } : {}),
      ...(guessColors ? { colors: guessColors } : {}),
    }),
    [guesses, holeOver, hole, setGuessExt, isVeiled, guessLocked, guessColors],
  );

  const strokes = strokesOf(shots);
  const holed = shots.some((s) => s.status === "in");
  const outOfShots = !holed && (shots.length >= MAX_SHOTS || pickedUp);
  const finished = (holed || outOfShots) && !flight;
  const busy = !!flight || holed || outOfShots;
  const exploring = holed && !flight && hold !== null;
  // While exploring, the controls move again (but there's no swinging).
  const locked = busy && !exploring;
  const sweep = exploring ? level.free.find((c) => c.name !== hold) : undefined;
  // Flight holes explore their t = 1 landing map.
  const exploreHole = useMemo(() => (flightHole ? landingHole(flightHole) : hole), [flightHole, hole]);
  const curve = useMemo(
    () => (exploring && sweep ? exploreCurve(exploreHole, settings, sweep) : null),
    [exploring, sweep, exploreHole, settings],
  );
  // Hidden constants stay masked until the hole is over; veiled ones stay masked after it too.
  const veiledShown = useMemo(() => {
    if (!veiledKey) return null;
    const mask: Record<string, string> = {};
    const reveal: Record<string, string> = {};
    for (const h of hole.hidden) (isVeiled(h.label) ? mask : reveal)[h.name] = h.label;
    const sub = (e: Expr) => substitute(e, hole.fixed, { mask, reveal });
    return { defs: level.defs.map((d) => ({ name: d.name, expr: sub(d.expr) })), x: sub(level.x), y: sub(level.y) };
  }, [veiledKey, isVeiled, hole, level]);
  const shown = finished ? (veiledShown ?? hole) : hole.masked;

  /* ----- Theory ghost: the current settings, evaluated with the player's guesses ----- */
  const classicGhost = useMemo(() => {
    if (flightHole || finished || hole.hidden.length === 0) return null;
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
  }, [flightHole, finished, hole, guesses, settings]);
  // Flight holes: the theory route (masked formulas + guesses only), resolved against the
  // visible hazards, so the ghost also says when your model expects a tree to stop it.
  const ghostFlight = useMemo(() => {
    if (!flightHole || finished) return null;
    const path = ghostPathOf(flightHole, guesses, settings);
    if (!path) return null;
    const r = resolveFlight(path, flightHole.hazards, target, level.radius);
    const blocked = r.status === "blocked" ? (r.contact ?? null) : null;
    // A predicted stop ends the dashed route there, as the note says.
    return { path: blocked ? pathUntil(path, blocked.t) : path, rest: finite(r.rest) ? r.rest : null, blocked };
  }, [flightHole, finished, guesses, settings, target, level.radius]);
  const ghost = flightHole ? (ghostFlight?.rest ?? null) : classicGhost;
  const ghostPath = ghostFlight?.path ?? null;
  const ghostBlocked = ghostFlight?.blocked ?? null;
  const ghostMiss = ghost ? Math.hypot(ghost.x - target.x, ghost.y - target.y) : null;

  /** Per hidden constant: the parsed guess and how it compares (only computed once revealed). */
  const calls = finished
    ? hole.hidden.filter((h) => !isVeiled(h.label)).map((h) => {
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

  /* ----- Guess persistence (daily): debounced, flushed once when the hole unmounts ----- */
  const [persist] = useState(() => persistGuesses);
  const pending = useRef<Record<string, string> | null>(null);
  useEffect(() => {
    if (!persist) return;
    pending.current = guesses;
    const id = setTimeout(() => {
      if (pending.current) persist(pending.current);
      pending.current = null;
    }, 300);
    return () => clearTimeout(id);
  }, [persist, guesses]);
  useEffect(
    () => () => {
      if (persist && pending.current) persist(pending.current);
      pending.current = null;
    },
    [persist],
  );

  // Let the shell park this hole's state.
  useEffect(() => {
    if (stateRef) stateRef.current = { settings, shots, guesses };
  });

  /* ----- Swing ----- */
  const swing = () => {
    if (busy) return;
    sfx.unlock();
    sfx.thwack();
    const shot = flightHole ? flightShot(flightHole, settings, target) : classicShot(hole, settings);
    const { status } = shot;
    const { x, y } = shot.landing;
    const allShots = [...shots, shot];
    setShots(allShots);
    const lip = status === "ok" && Math.hypot(x - target.x, y - target.y) < LIP_FACTOR * level.radius;
    setFlight({
      from: { ...TEE },
      to: { x, y },
      lost: status === "lost",
      status,
      lip,
      settle: settleMs(status, lip),
    });
    const newStrokes = strokesOf(allShots);
    const ended = status === "in" || allShots.length >= MAX_SHOTS;
    const score = ended ? (status === "in" ? newStrokes : PICKED_UP) : null;
    // Recorded at the swing that ends the hole; only shown once the hole is over.
    const called =
      ended &&
      hole.hidden.length > 0 &&
      hole.hidden.every((h) => {
        const g = parseGuess(guesses[h.label]);
        return g !== null && guessVerdict(g, h.value) === "exact";
      });
    const report: SwingReport = { shot, shots: allShots, strokes: newStrokes, ended, score, called, guesses };
    onSwing?.(report);
    if (ended) onFinish?.(report);
  };

  const onFlightDone = () => {
    setFlight(null);
    onRest?.();
  };

  // Landing sounds fire at touchdown; the cup sound waits for the visual drop (onCup).
  const onLand = () => {
    const s = shots[shots.length - 1];
    if (!s || s.status === "in") return;
    if (s.status === "blocked") sfx.thunk();
    else if (s.status === "ob" || s.status === "water") sfx.splash();
    else if (s.status === "lost") sfx.vanish();
    else if (Math.hypot(s.landing.x - target.x, s.landing.y - target.y) < LIP_FACTOR * level.radius) sfx.lipOut();
    else sfx.thud(Math.min(1, Math.hypot(s.landing.x, s.landing.y) / PLANE));
  };

  /* ----- Fast controls: steppers and keyboard ----- */

  /** Which control the nudge keys move (0 or 1); set by focusing or pressing a control row. */
  const [activeControl, setActiveControlState] = useState(() =>
    Math.min(Math.max(0, initialActiveControl ?? 0), Math.max(0, level.free.length - 1)),
  );
  const [reportActive] = useState(() => onActiveControl);
  const setActiveControl = useCallback(
    (idx: number) => {
      setActiveControlState(idx);
      reportActive?.(idx);
    },
    [reportActive],
  );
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
    setSettings(copySettings(s.settings));
  };
  const restore = (s: Settings) => setSettings(copySettings(s));

  // The window listener is attached once and reads everything through this ref.
  const live = useRef({ swing, stepControl, restoreLast, busy, locked, finished, holed, exploring, activeControl, level, onNext, onNewPin, noExplore });
  useEffect(() => {
    live.current = { swing, stepControl, restoreLast, busy, locked, finished, holed, exploring, activeControl, level, onNext, onNewPin, noExplore };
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
          if (L.finished) L.onNext?.();
          return;
        case "r":
          if (L.finished) L.onNewPin?.();
          return;
        case "e":
          if (L.finished && L.holed && !L.exploring && !L.noExplore) setHold(L.level.free[0].name);
          return;
        case "Escape":
          if (L.exploring) setHold(null);
          return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setActiveControl]);

  const lastShot = flight ? null : (shots[shots.length - 1] ?? null);
  const listShots = flight ? shots.slice(0, -1) : shots;
  // A moving pin compares each swing only with its own pin (warmer / colder would compare
  // distances to different pins).
  const hc = useMemo(() => {
    if (flight) return null;
    if (!pins) return hotCold(shots, target, level.radius);
    return shots.length ? hotCold(shots.slice(-1), pinFor(pins, shots.length - 1), level.radius) : null;
  }, [flight, shots, target, pins, level.radius]);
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

  /* ----- Flight-hole plane extras (all undefined on classic holes) ----- */
  const paths = useMemo(() => (flightHole ? shots.map((s) => s.path) : undefined), [flightHole, shots]);
  const latest = shots[shots.length - 1];
  const flightPath = flightHole && flight ? (latest?.path ?? null) : undefined;
  const contact: Contact | null | undefined = flightHole ? (latest?.contact ?? null) : undefined;
  // Only for settings already swung: the flag evaluates the true formulas. Never for a
  // blocked shot (its t = 1 landing is exactly what the tree or wall withholds), and only
  // when the twin lands somewhere new: an exact mirror lands on the ball itself, which tells
  // the player nothing and just covers the ball.
  const mirrorAt = useMemo(() => {
    if (!flightHole || !lastShot || lastShot.status === "blocked") return undefined;
    const p = mirrorFlagAt(flightHole, lastShot.settings);
    if (!p) return null;
    return Math.hypot(p.x - lastShot.landing.x, p.y - lastShot.landing.y) < MIRROR_MIN_GAP ? null : p;
  }, [flightHole, lastShot]);

  return {
    hole, level, target, flightHole, hazards,
    settings, setSettings, shots, guesses, flight, hold, setHold,
    guessCtx, strokes, holed, outOfShots, finished, busy, exploring, locked, sweep, curve, shown,
    ghost, ghostPath, ghostBlocked, ghostMiss, calls, detective,
    ace, confettiCount, reducedMotion, replay,
    swing, onFlightDone, onLand, activeControl, setActiveControl, stepControl, restoreLast, restore,
    lastShot, listShots, hc, feedback,
    paths, flightPath, contact, mirrorAt,
    pins, pinIndex, nextPin, pinRule,
  };
}

export type HoleState = ReturnType<typeof useHole>;
