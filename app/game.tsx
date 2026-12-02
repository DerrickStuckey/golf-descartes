"use client";

import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { LEVELS, dailyHole, generateHole, type Hole, type Level, type Settings } from "./levels";
import { FLIGHT_LEVELS } from "./holes/flight";
import { generateFlightHole } from "./engine/generate";
import type { FlightShot, Point } from "./engine/types";
import {
  subscribeBest, readBestRaw, parseBest, saveBest, type Mode, type HoleRecord, type DailyStore, localDate, readDaily,
  patchDaily, readMode, saveMode, firstOpenDaily, flushDailyGuesses,
  subscribeFlightBest, readFlightBestRaw, parseFlightBest, saveFlightBest,
} from "./store";
import { MAX_SHOTS, type Shot } from "./types";
import { HoleView } from "./ui/HoleView";
import { MuteButton } from "./ui/MuteButton";
import { shareText, NextCourse, ShareButton } from "./ui/Share";
import { fmt, relPar } from "./ui/format";
import type { HoleSnapshot, SwingReport } from "./ui/useHole";

/** The hole list each mode plays: the classic nine, or the Flight Range templates. */
const levelsOf = (m: Mode): Level[] => (m === "flight" ? FLIGHT_LEVELS : LEVELS);

/** A fresh, randomly rolled hole (practice and the Flight Range). */
function rollHole(m: Mode, idx: number): Hole {
  return m === "flight" ? generateFlightHole(FLIGHT_LEVELS[idx]) : generateHole(LEVELS[idx]);
}

type HoleInit = { settings?: Settings; shots?: FlightShot[]; guesses?: Record<string, string>; replay?: boolean };

/** Daily: rebuild the date's seeded hole and its stored swings, guesses and controls. */
function dailyOpen(date: string, store: DailyStore, idx: number): { hole: Hole; init: HoleInit } {
  const rec = store.holes[idx];
  const saved = rec?.shots ?? [];
  const last = saved[saved.length - 1];
  return {
    hole: dailyHole(date, idx),
    init: {
      shots: saved,
      guesses: rec?.guesses ?? {},
      settings: last ? { values: { ...last.settings.values }, fns: { ...last.settings.fns } } : undefined,
      replay: rec?.score != null,
    },
  };
}

/** The opening state: practice hole 1, the first range card, or (after a reload mid-daily) today's course. */
function initialState() {
  const mode = readMode();
  const today = localDate();
  const daily = readDaily(today);
  if (mode === "daily") {
    const idx = firstOpenDaily(daily);
    return { mode, today, daily, idx, ...dailyOpen(today, daily, idx) };
  }
  return { mode, today, daily, idx: 0, hole: rollHole(mode, 0), init: {} as HoleInit };
}

/** A practice or range hole parked while the player visits another mode. */
type Stash = HoleSnapshot & { idx: number; hole: Hole };
type ShotRecord = { shots: FlightShot[]; target: Point; score: number | null; detective?: boolean };

const isDone = (shots: FlightShot[]) => shots.some((x) => x.status === "in") || shots.length >= MAX_SHOTS;

/* ---------------- Game ---------------- */

// Holes are randomized, so render only in the browser to avoid a server/client mismatch.
const noopSubscribe = () => () => {};
export default function FunctionGolfApp() {
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  if (!mounted) return <div className="min-h-[80vh]" />;
  return <FunctionGolf />;
}

const MODE_LABEL: Record<Mode, string> = { practice: "Practice", daily: "Daily", flight: "Flight Range" };

function FunctionGolf() {
  const [init] = useState(initialState);
  const [mode, setMode] = useState<Mode>(init.mode);
  const [levelIdx, setLevelIdx] = useState(init.idx);
  const [hole, setHole] = useState<Hole>(init.hole);
  /** Seeds the HoleView's state; `holeKey` remounts it so every hole starts fresh. */
  const [holeInit, setHoleInit] = useState<HoleInit>(init.init);
  const [holeKey, setHoleKey] = useState(0);
  const level = hole.level;
  const levels = levelsOf(mode);

  /** This hole's score just beat a stored best (set where a best is saved). */
  const [newBest, setNewBest] = useState(false);
  const [card, setCard] = useState<(number | null)[]>(() => LEVELS.map(() => null));
  /** Practice: the latest finished result per hole, for the share grid. */
  const [history, setHistory] = useState<(HoleRecord | null)[]>(() => LEVELS.map(() => null));
  const [rangeCard, setRangeCard] = useState<(number | null)[]>(() => FLIGHT_LEVELS.map(() => null));
  const [rangeHistory, setRangeHistory] = useState<(ShotRecord | null)[]>(() => FLIGHT_LEVELS.map(() => null));
  /** The daily course's date, fixed when daily mode is entered (so a midnight rollover can't swap pins mid-hole). */
  const [today, setToday] = useState(init.today);
  const [daily, setDaily] = useState<DailyStore>(init.daily);
  /** Practice / range holes in progress, kept while the player is in another mode. */
  const stashes = useRef<Partial<Record<Mode, Stash>>>({});
  /** The mounted hole's live state (written by useHole after every commit). */
  const holeState = useRef<HoleSnapshot | null>(null);
  /** Which control the nudge keys move; outlives each HoleView so it carries over between holes. */
  const [activeControl, setActiveControl] = useState(0);
  /**
   * What the scoreboard showed when the latest swing was hit. While the ball is in the
   * air (and dropping), the card, best and share text stay as they were, so the result
   * isn't given away before the landing. Storage is still written at swing time.
   */
  const [frozen, setFrozen] = useState<{ card: (number | null)[]; best: number | undefined; share: string } | null>(null);
  const bestRaw = useSyncExternalStore(subscribeBest, readBestRaw, () => "{}");
  const best = useMemo(() => parseBest(bestRaw), [bestRaw]);
  const rangeBestRaw = useSyncExternalStore(subscribeFlightBest, readFlightBestRaw, () => "{}");
  const rangeBest = useMemo(() => parseFlightBest(rangeBestRaw), [rangeBestRaw]);

  /** Mount hole `h` at `idx` with `hi` as its starting state. */
  const mountHole = (idx: number, h: Hole, hi: HoleInit) => {
    setLevelIdx(idx);
    setFrozen(null);
    setNewBest(false);
    setHole(h);
    setHoleInit(hi);
    setHoleKey((k) => k + 1);
  };

  /**
   * Open hole idx. Practice and the range roll a fresh pin. Daily rebuilds the date's seeded
   * hole and replays its stored swings, so a refresh or revisit can't reroll the pin or the attempt.
   */
  const goTo = (idx: number, m: Mode = mode, date: string = today) => {
    if (m === "daily") {
      const d = dailyOpen(date, readDaily(date), idx);
      mountHole(idx, d.hole, d.init);
      return;
    }
    mountHole(idx, rollHole(m, idx), {});
  };

  const switchMode = (m: Mode) => {
    saveMode(m);
    // Park a practice / range hole (pin, swings, guesses, controls) so coming back resumes it.
    if (mode !== "daily" && m !== mode && holeState.current) stashes.current[mode] = { idx: levelIdx, hole, ...holeState.current };
    if (m === "daily") {
      const date = localDate();
      const store = readDaily(date);
      setToday(date);
      setDaily(store);
      setMode("daily");
      goTo(firstOpenDaily(store), "daily", date);
      return;
    }
    setMode(m);
    const stash = stashes.current[m];
    delete stashes.current[m];
    if (stash) {
      // A finished hole comes back quietly: no second fanfare, confetti or shake.
      mountHole(stash.idx, stash.hole, { settings: stash.settings, shots: stash.shots, guesses: stash.guesses, replay: isDone(stash.shots) });
      return;
    }
    const first = (m === "flight" ? rangeCard : card).findIndex((v) => v === null);
    goTo(first === -1 ? 0 : first, m);
  };

  const dailyCard = useMemo(() => LEVELS.map((_, i) => daily.holes[i]?.score ?? null), [daily]);
  const shownCard = mode === "daily" ? dailyCard : mode === "flight" ? rangeCard : card;
  const liveShare = shownCard.every((v) => v !== null)
    ? mode === "daily"
      ? shareText(today, dailyCard, LEVELS.map((_, i) => daily.holes[i] ?? null))
      : mode === "flight"
        ? shareText("Flight Range", rangeCard, rangeHistory, FLIGHT_LEVELS)
        : shareText("Practice", card, history)
    : "";
  const liveBest = mode === "flight" ? rangeBest[level.name] : best[levelIdx];
  // While a swing is in the air, show the scoreboard as it was when it was hit.
  const viewCard = frozen ? frozen.card : shownCard;
  const viewBest = frozen ? frozen.best : liveBest;
  const viewShare = frozen ? frozen.share : liveShare;
  const totalPlayed = viewCard.reduce<number>((a, v) => a + (v ?? 0), 0);
  const parPlayed = viewCard.reduce<number>((a, v, i) => a + (v === null ? 0 : levels[i].par), 0);
  const allDone = viewCard.every((v) => v !== null);
  const doneLabel = mode === "daily" ? "Daily complete" : mode === "flight" ? "Range complete" : "Round complete";

  const onSwing = (r: SwingReport) => {
    const { score } = r;
    const target = hole.target;
    setFrozen({ card: viewCard, best: viewBest, share: viewShare });
    if (mode === "daily") {
      // Daily holes are classic, so every shot is a classic Shot.
      setDaily(patchDaily(today, levelIdx, { shots: r.shots as Shot[], target, score, guesses: r.guesses, detective: r.called }));
    }
    if (score === null) return;
    if (mode === "practice") {
      setCard((c) => c.map((v, i) => (i === levelIdx ? score : v)));
      setHistory((h) => h.map((v, i) => (i === levelIdx ? { shots: r.shots as Shot[], target, score, detective: r.called } : v)));
    } else if (mode === "flight") {
      setRangeCard((c) => c.map((v, i) => (i === levelIdx ? score : v)));
      setRangeHistory((h) => h.map((v, i) => (i === levelIdx ? { shots: r.shots, target, score, detective: r.called } : v)));
    }
    if (r.shot.status !== "in") return;
    if (mode === "flight") {
      const prev = rangeBest[level.name];
      if (prev === undefined || score < prev) {
        if (prev !== undefined) setNewBest(true);
        saveFlightBest({ ...rangeBest, [level.name]: score });
      }
    } else if (best[levelIdx] === undefined || score < best[levelIdx]) {
      if (best[levelIdx] !== undefined) setNewBest(true);
      saveBest({ ...best, [levelIdx]: score });
    }
  };

  const persistGuesses =
    mode === "daily"
      ? (g: Record<string, string>) => flushDailyGuesses({ today, idx: levelIdx, target: hole.target, guesses: g })
      : undefined;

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
      <div className="mb-3 inline-flex flex-wrap rounded-lg border border-white/10 p-0.5 font-mono text-xs" role="radiogroup" aria-label="Mode">
        {(["practice", "daily", "flight"] as const).map((m) => (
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
            {m === "daily" ? `Daily · ${mode === "daily" ? today : localDate()}` : MODE_LABEL[m]}
          </button>
        ))}
      </div>

      {mode === "flight" ? (
        /* Flight Range: one card per template. On phones a single swipeable row (the lesson
           also heads the hole card), so the plane stays near the top of the screen. */
        <nav
          className="mb-6 flex snap-x gap-2 overflow-x-auto pb-1 sm:grid sm:grid-cols-3 sm:overflow-visible sm:pb-0 lg:grid-cols-6"
          aria-label="Flight Range holes"
        >
          {FLIGHT_LEVELS.map((l, i) => {
            const sc = viewCard[i];
            const b = i === levelIdx ? viewBest : rangeBest[l.name];
            return (
              <button
                key={l.name}
                type="button"
                onClick={() => goTo(i)}
                aria-current={i === levelIdx ? "true" : undefined}
                className={`flex w-40 shrink-0 snap-start flex-col gap-1 rounded-xl border p-2.5 text-left transition-colors sm:w-auto sm:p-3 ${
                  i === levelIdx
                    ? "border-emerald-400/60 bg-emerald-400/10 text-white"
                    : "border-white/10 text-white/60 hover:border-white/25 hover:text-white"
                }`}
              >
                <span className="flex items-baseline justify-between gap-2 font-mono text-xs">
                  <span className="font-semibold text-white">{l.name}</span>
                  {sc !== null && <span className={sc <= l.par ? "text-emerald-300" : "text-rose-300"}>{fmt(sc, 1)}</span>}
                </span>
                <span className="font-mono text-[10px] text-white/40">
                  {l.course ? `${l.course} · ` : ""}tier {l.tier ?? 1} · par {l.par}
                  {b !== undefined && ` · best ${fmt(b, 1)}`}
                </span>
                {l.lesson && <span className="hidden text-[11px] leading-snug text-white/45 sm:block">{l.lesson}</span>}
              </button>
            );
          })}
        </nav>
      ) : (
        /* hole selector */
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
      )}

      <HoleView
        key={holeKey}
        hole={hole}
        title={mode === "flight" ? `Range ${levelIdx + 1}: ${level.name}` : `Hole ${levelIdx + 1}: ${level.name}`}
        best={viewBest}
        newBest={newBest}
        initial={holeInit}
        onSwing={onSwing}
        onFlightDone={() => setFrozen(null)}
        persistGuesses={persistGuesses}
        stateRef={holeState}
        initialActiveControl={activeControl}
        onActiveControl={setActiveControl}
        onNext={levelIdx < levels.length - 1 ? () => goTo(levelIdx + 1) : undefined}
        // The daily course has one pin per hole.
        onNewPin={mode !== "daily" ? () => goTo(levelIdx) : undefined}
        roundNote={
          allDone ? (
            <>
              {doneLabel}: {fmt(totalPlayed, 1)} ({relPar(totalPlayed - parPlayed)}). Share it below.
            </>
          ) : null
        }
      />

      {/* Round summary and share grid: full width below the plane, never squeezed into the overlay. */}
      {allDone && (
        <section
          aria-label={mode === "daily" ? "Daily course result" : mode === "flight" ? "Flight Range result" : "Round result"}
          className="mt-6 flex flex-col items-center rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-center"
        >
          <p className="font-mono text-sm text-white/70">
            {doneLabel}: {fmt(totalPlayed, 1)} ({relPar(totalPlayed - parPlayed)})
          </p>
          <ShareButton text={viewShare} />
          {mode === "daily" && <NextCourse date={today} onReady={() => switchMode("daily")} />}
        </section>
      )}
    </div>
  );
}
