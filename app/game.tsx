"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { LEVELS, dailyHole, generateHole, type Hole, type Level, type Settings } from "./levels";
import { FLIGHT_LEVELS } from "./holes/flight";
import { generateFlightHole } from "./engine/generate";
import type { FlightShot, Point } from "./engine/types";
import {
  subscribeBest, readBestRaw, parseBest, saveBest, type Mode, type HoleRecord, type DailyStore, localDate, readDaily,
  patchDaily, readMode, saveMode, firstOpenDaily, flushDailyGuesses,
  subscribeFlightBest, readFlightBestRaw, parseFlightBest, saveFlightBest,
} from "./store";
import { MAX_SHOTS, PICKED_UP, type Shot } from "./types";
import {
  parseHash, pinHash, pinRng, randomPinSeed, screenHash, seedCode,
  type Challenge, type HoleRef, type PinLink, type Route, type Screen,
} from "./codec";
import { HoleView } from "./ui/HoleView";
import { MuteButton } from "./ui/MuteButton";
import { shareText, NextCourse, ShareButton } from "./ui/Share";
import { fmt, relPar } from "./ui/format";
import { strokesOf, type HoleSnapshot, type SwingReport } from "./ui/useHole";
import { hashSnapshot, linkTo, mirrorHash, navigate, serverHash, subscribeHash } from "./ui/hashRoute";
import { ChallengeBanner, ChallengeCard, CopyButton, dotCodes, type Result } from "./ui/ChallengeBanner";
import TourScreen from "./ui/tour/TourScreen";
import { planTour, tourHole, tourPar } from "./run/tour";
import { pinFor } from "./engine/pins";
import type { RunState } from "./run/run";

/* ---------------- Classic and Flight Range ---------------- */

/** The hole list each mode plays: the classic nine, or the Flight Range templates. */
const levelsOf = (m: Mode): Level[] => (m === "flight" ? FLIGHT_LEVELS : LEVELS);

/** The hole a pin seed gives: the normal checked generators, fed pinRng(seed) (salted). Throws if none. */
function seededHole(m: Mode, idx: number, seed: number): Hole {
  return m === "flight" ? generateFlightHole(FLIGHT_LEVELS[idx], pinRng(seed)) : generateHole(LEVELS[idx], pinRng(seed));
}

/**
 * A fresh pin (practice and the Flight Range): a random 30-bit seed, shown as a six-letter
 * code, so every pin can be linked. A seed that can't build a hole is skipped.
 */
function rollHole(m: Mode, idx: number): { hole: Hole; seed: number } {
  let err: unknown;
  for (let k = 0; k < 8; k++) {
    const seed = randomPinSeed();
    try {
      return { hole: seededHole(m, idx, seed), seed };
    } catch (e) {
      err = e;
    }
  }
  throw err;
}

const modeOfRef = (ref: HoleRef): Mode => (ref.kind === "flight" ? "flight" : "practice");
const refOf = (m: Mode, idx: number): HoleRef => (m === "flight" ? { kind: "flight", idx } : { kind: "classic", idx });

/** A pin link's hole, or a friendly error if this build can't make it. */
function linkedHole(pin: PinLink): { mode: Mode; idx: number; hole: Hole; seed: number } | { error: string } {
  if (pin.ref.kind === "tour" || pin.seed === null) return { error: "That link is for a tour." };
  const mode = modeOfRef(pin.ref);
  try {
    return { mode, idx: pin.ref.idx, hole: seededHole(mode, pin.ref.idx, pin.seed), seed: pin.seed };
  } catch {
    return { error: `Pin #${seedCode(pin.seed)} can't be built on this hole. Here is a fresh pin instead.` };
  }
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

/** A practice or range hole parked while the player visits another mode or screen. */
type Stash = HoleSnapshot & { idx: number; hole: Hole; seed: number | null };
type ShotRecord = { shots: FlightShot[]; target: Point; score: number | null; detective?: boolean };

const isDone = (shots: FlightShot[]) => shots.some((x) => x.status === "in") || shots.length >= MAX_SHOTS;

/** A finished single hole as a challenge row: its score and one dot per swing. */
function resultOf(shots: FlightShot[], target: Point): Result | null {
  if (!isDone(shots)) return null;
  const sunk = shots.some((x) => x.status === "in");
  return { strokes: [sunk ? strokesOf(shots) : PICKED_UP], dots: [dotCodes(shots, () => target)] };
}

/**
 * Practice / range progress kept across screens (the classic game unmounts while the Tour
 * is shown). Module memory only: a reload starts fresh, as before.
 */
const PARK: {
  stashes: Partial<Record<Mode, Stash>>;
  card: (number | null)[];
  history: (HoleRecord | null)[];
  rangeCard: (number | null)[];
  rangeHistory: (ShotRecord | null)[];
} = {
  stashes: {},
  card: LEVELS.map(() => null),
  history: LEVELS.map(() => null),
  rangeCard: FLIGHT_LEVELS.map(() => null),
  rangeHistory: FLIGHT_LEVELS.map(() => null),
};

const parkHole = (m: Mode, stash: Stash) => {
  PARK.stashes[m] = stash;
};

type Section = "classic" | "flight";

type Opening = { mode: Mode; idx: number; hole: Hole; seed: number | null; init: HoleInit; linkError?: string };

/** Open a practice / range hole: the parked one, else the first unplayed card with a fresh pin. */
function openRoll(m: Mode): Opening {
  const stash = PARK.stashes[m];
  delete PARK.stashes[m];
  if (stash) {
    // A finished hole comes back quietly: no second fanfare, confetti or shake.
    return {
      mode: m,
      idx: stash.idx,
      hole: stash.hole,
      seed: stash.seed,
      init: { settings: stash.settings, shots: stash.shots, guesses: stash.guesses, replay: isDone(stash.shots) },
    };
  }
  const first = (m === "flight" ? PARK.rangeCard : PARK.card).findIndex((v) => v === null);
  const idx = first === -1 ? 0 : first;
  const r = rollHole(m, idx);
  return { mode: m, idx, hole: r.hole, seed: r.seed, init: {} };
}

/** The opening state: a linked pin, the parked hole, or (after a reload mid-daily) today's course. */
function initialState(section: Section, link: PinLink | undefined) {
  const today = localDate();
  const daily = readDaily(today);
  let open: Opening;
  const linked = link ? linkedHole(link) : null;
  if (linked && !("error" in linked)) {
    open = { ...linked, init: {} };
  } else if (section === "flight") {
    open = openRoll("flight");
  } else {
    const stored = readMode();
    const mode: Mode = stored === "daily" ? "daily" : "practice";
    if (mode === "daily") {
      const idx = firstOpenDaily(daily);
      open = { mode, idx, seed: null, ...dailyOpen(today, daily, idx) };
    } else open = openRoll("practice");
  }
  if (linked && "error" in linked) open.linkError = linked.error;
  return { today, daily, ...open };
}

type GameProps = {
  section: Section;
  /** A pin to open (from a #p or #x link); `linkKey` changes when a new link arrives. */
  link?: PinLink;
  linkKey?: string;
  challenge?: Challenge;
  /** The player moved off the linked pin: the shell drops the link from the URL. */
  onLinkDone?: () => void;
};

function FunctionGolf({ section, link, linkKey, challenge, onLinkDone }: GameProps) {
  const [init] = useState(() => initialState(section, link));
  const [mode, setMode] = useState<Mode>(init.mode);
  const [levelIdx, setLevelIdx] = useState(init.idx);
  const [hole, setHole] = useState<Hole>(init.hole);
  /** The seed the current practice / range pin was generated from (null on the daily course). */
  const [pinSeed, setPinSeed] = useState<number | null>(init.seed);
  /** Seeds the HoleView's state; `holeKey` remounts it so every hole starts fresh. */
  const [holeInit, setHoleInit] = useState<HoleInit>(init.init);
  const [holeKey, setHoleKey] = useState(0);
  const [linkError, setLinkError] = useState<string | null>(init.linkError ?? null);
  /** The link already opened (a new linkKey opens its pin, see below). */
  const [openedLink, setOpenedLink] = useState<string | null>(link ? (linkKey ?? null) : null);
  /** This hole's finished result (for challenges), or null while it is in play. */
  const [result, setResult] = useState<Result | null>(() => resultOf(init.init.shots ?? [], init.hole.target));
  const level = hole.level;
  const levels = levelsOf(mode);

  /** This hole's score just beat a stored best (set where a best is saved). */
  const [newBest, setNewBest] = useState(false);
  const [card, setCard] = useState<(number | null)[]>(() => PARK.card);
  /** Practice: the latest finished result per hole, for the share grid. */
  const [history, setHistory] = useState<(HoleRecord | null)[]>(() => PARK.history);
  const [rangeCard, setRangeCard] = useState<(number | null)[]>(() => PARK.rangeCard);
  const [rangeHistory, setRangeHistory] = useState<(ShotRecord | null)[]>(() => PARK.rangeHistory);
  /** The daily course's date, fixed when daily mode is entered (so a midnight rollover can't swap pins mid-hole). */
  const [today, setToday] = useState(init.today);
  const [daily, setDaily] = useState<DailyStore>(init.daily);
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

  // Keep the round cards across screens, and park the hole in play when this screen unmounts.
  useEffect(() => {
    PARK.card = card;
    PARK.history = history;
    PARK.rangeCard = rangeCard;
    PARK.rangeHistory = rangeHistory;
  }, [card, history, rangeCard, rangeHistory]);
  const live = useRef({ mode, levelIdx, hole, pinSeed });
  useEffect(() => {
    live.current = { mode, levelIdx, hole, pinSeed };
  });
  useEffect(() => {
    const lv = live;
    const hs = holeState;
    return () => {
      const l = lv.current;
      if (l.mode !== "daily" && hs.current) parkHole(l.mode, { idx: l.levelIdx, hole: l.hole, seed: l.pinSeed, ...hs.current });
    };
  }, []);

  /** The current pin as a link ref (null on the daily course). */
  const pinRef = mode === "daily" || pinSeed === null ? null : { ref: refOf(mode, levelIdx), seed: pinSeed };
  const onLinkedPin = (m: Mode, idx: number, seed: number | null) =>
    !!link && link.ref.kind !== "tour" && modeOfRef(link.ref) === m && link.ref.idx === idx && link.seed === seed;

  /** Mount hole `h` at `idx` with `hi` as its starting state. */
  const mountHole = (idx: number, h: Hole, hi: HoleInit, seed: number | null, m: Mode = mode) => {
    setLevelIdx(idx);
    setFrozen(null);
    setNewBest(false);
    setHole(h);
    setPinSeed(seed);
    setHoleInit(hi);
    setHoleKey((k) => k + 1);
    setResult(resultOf(hi.shots ?? [], h.target));
    if (link && !onLinkedPin(m, idx, seed)) onLinkDone?.();
  };

  // A new link while this screen is open: open its pin (adjusting state during render, keyed by linkKey).
  if (!link && openedLink !== null) setOpenedLink(null);
  if (link && linkKey && linkKey !== openedLink) {
    setOpenedLink(linkKey);
    const l = linkedHole(link);
    if ("error" in l) setLinkError(l.error);
    else {
      setLinkError(null);
      if (l.mode !== mode) {
        setMode(l.mode);
        if (l.mode !== "flight") saveMode(l.mode);
      }
      mountHole(l.idx, l.hole, {}, l.seed, l.mode);
    }
  }

  /**
   * Open hole idx. Practice and the range roll a fresh pin. Daily rebuilds the date's seeded
   * hole and replays its stored swings, so a refresh or revisit can't reroll the pin or the attempt.
   */
  const goTo = (idx: number, m: Mode = mode, date: string = today) => {
    if (m === "daily") {
      const d = dailyOpen(date, readDaily(date), idx);
      mountHole(idx, d.hole, d.init, null, m);
      return;
    }
    const r = rollHole(m, idx);
    mountHole(idx, r.hole, {}, r.seed, m);
  };

  const switchMode = (m: Mode) => {
    saveMode(m);
    // Park a practice / range hole (pin, swings, guesses, controls) so coming back resumes it.
    if (mode !== "daily" && m !== mode && holeState.current) parkHole(mode, { idx: levelIdx, hole, seed: pinSeed, ...holeState.current });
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
    const o = openRoll(m);
    mountHole(o.idx, o.hole, o.init, o.seed, m);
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

  /** The challenge applies only while its exact pin is the one in play. */
  const activeChallenge = challenge && onLinkedPin(mode, levelIdx, pinSeed) ? challenge : null;

  const onSwing = (r: SwingReport) => {
    const { score } = r;
    const target = hole.target;
    setFrozen({ card: viewCard, best: viewBest, share: viewShare });
    if (mode === "daily") {
      // Daily holes are classic, so every shot is a classic Shot.
      setDaily(patchDaily(today, levelIdx, { shots: r.shots as Shot[], target, score, guesses: r.guesses, detective: r.called }));
    }
    if (score === null) return;
    setResult({ strokes: [score], dots: [dotCodes(r.shots, () => target)] });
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
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        {section === "classic" ? (
          /* Classic sub-mode: practice (fresh pins) or today's seeded course. */
          <div className="inline-flex flex-wrap rounded-lg border border-white/10 p-0.5 font-mono text-xs" role="radiogroup" aria-label="Classic mode">
            {(["practice", "daily"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                onClick={() => mode !== m && switchMode(m)}
                className={`rounded-md px-3 py-1 transition-colors ${mode === m ? "bg-emerald-400/15 text-white" : "text-white/50 hover:text-white"}`}
              >
                {m === "daily" ? `Daily · ${mode === "daily" ? today : localDate()}` : "Practice"}
              </button>
            ))}
          </div>
        ) : (
          <p className="font-mono text-xs text-white/50">Six parametric flights: the ball follows the curve, and hazards are clues.</p>
        )}
        <span className="font-mono text-sm text-white/60">
          Total <span className="text-white">{fmt(totalPlayed, 1)}</span> <span className="text-white/40">({relPar(totalPlayed - parPlayed)})</span>
        </span>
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
                {sc !== null && <span className={sc <= l.par ? "ml-1.5 text-emerald-300" : "ml-1.5 text-rose-300"}>{fmt(sc, 1)}</span>}
              </button>
            );
          })}
        </nav>
      )}

      {linkError && <LinkError message={linkError} onClose={() => setLinkError(null)} />}
      {activeChallenge && <ChallengeBanner challenge={activeChallenge} par={level.par} what={`${level.name} · par ${level.par}`} />}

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
          ) : activeChallenge ? (
            <>Your challenge result is below the plane.</>
          ) : null
        }
      />

      {/* This pin's code and link; once finished, a challenge (or the comparison card). */}
      {pinRef && (
        <div className="mt-4 flex flex-wrap items-center gap-3 font-mono text-xs text-white/45">
          <span>
            Pin <span className="text-white/80">#{seedCode(pinRef.seed)}</span>
          </span>
          <CopyButton text={() => linkTo(pinHash(pinRef))} label="Copy pin link" />
          <span className="text-white/30">Anyone opening it gets this exact pin.</span>
        </div>
      )}
      {pinRef && result && !frozen && (
        <ChallengeCard key={`challenge:${holeKey}`} challenge={activeChallenge} target={pinRef} mine={result} par={level.par} />
      )}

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

function LinkError({ message, onClose }: { message: string; onClose: () => void }) {
  return (
    <div role="alert" className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-rose-300/30 bg-rose-300/5 px-4 py-3 text-sm text-rose-100/90">
      <span>{message}</span>
      <button type="button" onClick={onClose} aria-label="Dismiss" className="font-mono text-xs text-white/50 hover:text-white">
        ✕
      </button>
    </div>
  );
}

/* ---------------- Tour challenges ---------------- */

/** A finished tour (scored, not retired) as a challenge row: strokes and dots per hole. */
function tourResult(s: RunState): Result | null {
  if (s.daily || s.phase !== "done" || !s.scored || s.holes.some((h) => !h.done || h.score === null)) return null;
  try {
    const plan = planTour(s.seed);
    return {
      strokes: s.holes.map((h) => h.score as number),
      dots: s.holes.map((h, i) => {
        const th = tourHole(plan, i);
        return dotCodes(h.shots, (k) => (th.hole.pins?.length ? pinFor(th.hole.pins, k) : th.hole.target));
      }),
    };
  } catch {
    return null;
  }
}

function TourWithChallenge({ seed, challenge }: { seed?: string; challenge?: Challenge }) {
  const [run, setRun] = useState<RunState | null>(null);
  /** A run that was already over when this screen opened: it predates the link, so it can't answer it. */
  const [stale, setStale] = useState<RunState | null>(null);
  const first = useRef(true);
  const over = run && (run.phase === "done" || run.phase === "abandoned") ? run : null;
  const result = useMemo(() => (over ? tourResult(over) : null), [over]);
  const sameSeed = !!challenge && !!run && !run.daily && challenge.ref.kind === "tour" && run.seed === challenge.ref.seed;
  const forThis = sameSeed && run !== stale ? challenge : null;
  const parSeed = run?.seed ?? (challenge?.ref.kind === "tour" ? challenge.ref.seed : null);
  const par = useMemo(() => {
    try {
      return parSeed ? tourPar({ holes: planTour(parSeed).slots }) : 0;
    } catch {
      return 0;
    }
  }, [parSeed]);
  return (
    <>
      {challenge?.ref.kind === "tour" && (!run || sameSeed) && (
        <ChallengeBanner challenge={challenge} par={par} what={`Grand Tour #${challenge.ref.seed}`} />
      )}
      <TourScreen
        seed={seed}
        onSeed={(s) => {
          // Mirror the seed so a reload resumes this tour (a challenge link stays as it is).
          if (!challenge) mirrorHash(screenHash("tour", s));
        }}
        onState={(s) => {
          if (first.current) {
            first.current = false;
            if (s.phase === "done" || s.phase === "abandoned") setStale(s);
          }
          setRun(s);
        }}
      />
      {over && !over.daily &&
        (sameSeed && over === stale ? (
          <p className="mt-4 font-mono text-xs text-white/45">
            You finished this tour before opening the link, so it can&apos;t answer the challenge (and a replay with the Bag known is unscored).
          </p>
        ) : result ? (
          <ChallengeCard key={over.seed} challenge={forThis} target={{ ref: { kind: "tour", seed: over.seed }, seed: null }} mine={result} par={par} />
        ) : forThis ? (
          <p className="mt-4 font-mono text-xs text-white/45">Only a finished, scored tour can answer a challenge.</p>
        ) : null)}
    </>
  );
}

/* ---------------- The shell ---------------- */

const NAV: { screen: Screen; label: string; blurb: string }[] = [
  { screen: "tour", label: "Grand Tour", blurb: "9 holes · 3 courses · one Bag of secrets" },
  { screen: "daily-tour", label: "Daily Tour", blurb: "today's tour, same for everyone" },
  { screen: "classic", label: "Classic", blurb: "practice & the daily nine" },
  { screen: "flight", label: "Flight Range", blurb: "learn the parametric flights" },
];

// Holes are randomized, so render only in the browser to avoid a server/client mismatch.
const noopSubscribe = () => () => {};
export default function GolfDesCartesApp() {
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  if (!mounted) return <div className="min-h-[80vh]" />;
  return <Shell />;
}

function Shell() {
  const hash = useSyncExternalStore(subscribeHash, hashSnapshot, serverHash);
  const route: Route = useMemo(() => parseHash(hash), [hash]);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const screen = route.screen;
  const go = (s: Screen) => navigate(screenHash(s));
  const linkError = route.error && dismissed !== hash ? route.error : null;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl" aria-label="Golf DesCartes">
            {/* Fade "Des" and the trailing "es" so it also reads as "Golf Cart". */}
            Golf <span className="text-white/20">Des</span>Cart<span className="text-white/20">es</span>
          </h1>
          <p className="mt-1 max-w-xl text-sm text-white/50">
            Tune the controls so the point (<i>x</i>, <i>y</i>) lands in the hole. Every swing costs a stroke. The constants change every time you
            play, and the ones marked <span className="text-amber-300">?</span> stay hidden until the hole is over.
          </p>
        </div>
        <MuteButton />
      </header>

      {/* Top navigation: the Grand Tour is the headline way to play. */}
      <nav aria-label="Ways to play" className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-[1.6fr_1fr_1fr_1fr]">
        {NAV.map((n, i) => {
          const on = screen === n.screen;
          const headline = i === 0;
          return (
            <a
              key={n.screen}
              href={screenHash(n.screen)}
              onClick={(e) => {
                e.preventDefault();
                go(n.screen);
              }}
              aria-current={on ? "page" : undefined}
              className={`flex flex-col rounded-xl border px-3 py-2.5 transition-colors ${headline ? "col-span-2 sm:col-span-1" : ""} ${
                on
                  ? headline
                    ? "border-emerald-300/70 bg-emerald-400/15 text-white"
                    : "border-emerald-400/50 bg-emerald-400/10 text-white"
                  : headline
                    ? "border-emerald-300/30 bg-emerald-400/[0.05] text-white/85 hover:border-emerald-300/60"
                    : "border-white/10 text-white/60 hover:border-white/25 hover:text-white"
              }`}
            >
              <span className={`font-semibold ${headline ? "text-base sm:text-lg" : "text-sm"}`}>
                {n.label}
                {headline && <span className="ml-2 rounded bg-emerald-400/20 px-1.5 py-0.5 align-middle font-mono text-[10px] text-emerald-200 uppercase">Start here</span>}
              </span>
              <span className="font-mono text-[10px] text-white/40">{n.blurb}</span>
            </a>
          );
        })}
      </nav>

      {linkError && <LinkError message={linkError} onClose={() => setDismissed(hash)} />}

      {screen === "tour" || screen === "daily-tour" ? (
        screen === "daily-tour" ? (
          <TourScreen daily />
        ) : (
          <TourWithChallenge key={route.challenge ? hash : "tour"} seed={route.tourSeed} challenge={route.challenge} />
        )
      ) : (
        <FunctionGolf
          key={screen}
          section={screen}
          link={route.pin}
          linkKey={route.pin ? hash : undefined}
          challenge={route.challenge}
          onLinkDone={() => navigate(screenHash(screen), { replace: true })}
        />
      )}
    </div>
  );
}
