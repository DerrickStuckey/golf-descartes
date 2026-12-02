"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { evaluate, evaluateDefs, type Expr } from "./expr";
import { LEVELS, PLANE, computeShot, dailyHole, exploreCurve, generateHole, nudge, type Hole, type Settings } from "./levels";
import * as sfx from "./sfx";
import { subscribeBest, readBestRaw, parseBest, saveBest, type Mode, type HoleRecord, type DailyStore, localDate, readDaily, patchDaily, readMode, saveMode, firstOpenDaily, flushDailyGuesses } from "./store";
import { MAX_SHOTS, type Point, type Shot, initSettings, type Flight, prefersReducedMotion, settleMs, PICKED_UP } from "./types";
import { Confetti } from "./ui/Confetti";
import { SliderControl } from "./ui/Controls";
import { FormulaLine } from "./ui/Formula";
import { MuteButton } from "./ui/MuteButton";
import { placeOnPlane, Plane, type Feedback } from "./ui/Plane";
import { shareText, NextCourse, ShareButton } from "./ui/Share";
import { LIP_FACTOR, DELTA_EPS, hotCold, SwingDelta } from "./ui/feedback";
import { fmt, scoreName, relPar, describeSettings } from "./ui/format";
import { GuessContext, parseGuess, withGuesses, guessVerdict } from "./ui/guess";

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

/** A practice hole parked while the player visits the daily course. */
type PracticeStash = { idx: number; hole: Hole; settings: Settings; shots: Shot[]; guesses: Record<string, string> };

/* ---------------- Game ---------------- */

// Holes are randomized, so render only in the browser to avoid a server/client mismatch.
const noopSubscribe = () => () => {};
export default function FunctionGolfApp() {
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  if (!mounted) return <div className="min-h-[80vh]" />;
  return <FunctionGolf />;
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
        <div className={`relative self-start ${finished && ace && !replay ? "gd-shake" : ""}`}>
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
                      {fmt(strokes, 1)} {strokes === 1 ? "stroke" : "strokes"} · par {level.par}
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
                  ? [levelIdx < LEVELS.length - 1 && "N next hole", mode === "practice" && "R new pin", holed && "E explore"].filter(Boolean).join(" · ")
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
