"use client";

import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import * as sfx from "../../sfx";
import { localDate } from "../../store";
import { PICKED_UP, prefersReducedMotion } from "../../types";
import type { Settings } from "../../levels";
import { isBoss } from "../../holes/bosses";
import { BAG_COLORS, BAG_KEYS, bagLabel, levelBag, type BagKey } from "../../run/bag";
import {
  bagReveal,
  budgetLeft,
  holeGuesses,
  runOver,
  runReducer,
  startRun,
  type RunAction,
  type RunHole,
  type RunState,
  type TourStart,
} from "../../run/run";
import { bagSeen, markBagSeen, readDailyTour, readRun, saveRun } from "../../run/storage";
import { isTourSeed, planTour, randomTourSeed, tourHole, type TourHole, type TourPlan } from "../../run/tour";
import { HoleView } from "../HoleView";
import { CourseCard } from "./CourseCard";
import { Notebook } from "./Notebook";
import { RunSummary } from "./RunSummary";
import { StarRow } from "./Stars";
import { BagIcon, TourMap } from "./TourMap";

/**
 * The Grand Tour screen. It drives app/run/run.ts through useReducer, mirrors every new
 * state to app/run/storage.ts, and resumes mid-hole on load (the HoleView is rebuilt from
 * the stored swings).
 *
 * Reveal rules kept here:
 * - while a ball is in the air the map, budget, stars and Notebook show the state from
 *   before the swing (`frozen`), so nothing is given away before it lands;
 * - Bag labels stay masked after a hole ends (HoleView `veiled`) and no explore mode
 *   (`noExplore`): Bag values are revealed only in the RunSummary.
 */
export type TourScreenProps = {
  /** The Daily Tour (today's local date as the seed). */
  daily?: boolean;
  /** A seeded tour to play (e.g. from a link). Omitted: resume the stored run or show the lobby. */
  seed?: string;
  /** Called with the seed whenever a seeded (non-daily) run is in play, e.g. to mirror it in the URL. */
  onSeed?: (seed: string) => void;
  /** Called with every new run state (e.g. the shell's challenge card reads the finished run). */
  onState?: (state: RunState) => void;
};

/* ---------------- Pure helpers ---------------- */

const startOf = (plan: TourPlan): TourStart => ({ seed: plan.seed, daily: plan.daily, bag: plan.bag, holes: plan.slots });

function planFor(seed: string, daily: boolean): TourPlan | null {
  try {
    return planTour(seed, { daily });
  } catch {
    return null;
  }
}

/** A stored run still matches what this build lays out for its seed (same Bag, same pars). */
function consistent(run: RunState, plan: TourPlan | null): boolean {
  if (!plan || plan.daily !== run.daily || plan.slots.length !== run.pars.length) return false;
  return BAG_KEYS.every((k) => plan.bag[k] === run.bag[k]) && plan.slots.every((s, i) => s.level.par === run.pars[i]);
}

/** Generated holes, per (seed, daily, i): generation is seeded, so a cache is safe. */
const HOLE_CACHE = new Map<string, TourHole | Error>();
function cachedHole(plan: TourPlan, i: number): TourHole | Error {
  const key = `${plan.daily ? "d" : "s"}|${plan.seed}|${i}`;
  let h = HOLE_CACHE.get(key);
  if (!h) {
    try {
      h = tourHole(plan, i);
    } catch (e) {
      h = e instanceof Error ? e : new Error(String(e));
    }
    HOLE_CACHE.set(key, h);
    if (HOLE_CACHE.size > 27) HOLE_CACHE.delete(HOLE_CACHE.keys().next().value!);
  }
  return h;
}
const okHole = (h: TourHole | Error | null): TourHole | null => (h instanceof Error ? null : h);

type Boot = { run: RunState | null; conflict: RunState | null; linkSeed: string | null };
function boot(daily: boolean, seed: string | undefined): Boot {
  if (daily) {
    const date = localDate();
    const stored = readDailyTour(date);
    if (stored && consistent(stored, planFor(date, true))) return { run: stored, conflict: null, linkSeed: null };
    const plan = planFor(date, true);
    return { run: plan ? startRun(startOf(plan)) : null, conflict: null, linkSeed: null };
  }
  const raw = readRun();
  const stored = raw && consistent(raw, planFor(raw.seed, false)) ? raw : null;
  const link = seed && isTourSeed(seed) ? seed : null;
  if (!link) return { run: stored, conflict: null, linkSeed: null };
  if (stored?.seed === link) return { run: stored, conflict: null, linkSeed: link };
  if (!stored || runOver(stored)) {
    const plan = planFor(link, false);
    return { run: plan ? startRun(startOf(plan), { scored: !bagSeen(link) }) : stored, conflict: null, linkSeed: link };
  }
  // A run is in progress and the link names another tour: let the player choose.
  return { run: null, conflict: stored, linkSeed: link };
}

type Act = RunAction | { type: "load"; state: RunState | null };
function reducer(s: RunState | null, a: Act): RunState | null {
  if (a.type === "load") return a.state;
  if (a.type === "start") return startRun(a.tour);
  return s ? runReducer(s, a) : s;
}

const sunkOf = (h: RunHole) => h.shots.some((x) => x.status === "in");
function initOf(h: RunHole) {
  const last = h.shots[h.shots.length - 1];
  const settings: Settings | undefined = last ? { values: { ...last.settings.values }, fns: { ...last.settings.fns } } : undefined;
  return { shots: h.shots, settings, replay: h.done };
}
function tourKeys(plan: TourPlan): BagKey[] {
  const used = new Set(plan.slots.flatMap((s) => Object.values(levelBag(s.level))));
  return BAG_KEYS.filter((k) => used.has(k));
}
function holesOfKeys(plan: TourPlan): Partial<Record<BagKey, number[]>> {
  const out: Partial<Record<BagKey, number[]>> = {};
  plan.slots.forEach((s, i) => {
    for (const k of Object.values(levelBag(s.level))) {
      const list = (out[k] ??= []);
      if (!list.includes(i + 1)) list.push(i + 1);
    }
  });
  return out;
}

/* ---------------- Screen ---------------- */

// Reads browser storage, so render only in the browser (as the classic game does).
const noopSubscribe = () => () => {};
export default function TourScreen(props: TourScreenProps) {
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  if (!mounted) return <div className="min-h-[60vh]" />;
  return <TourScreenInner key={props.daily ? "daily" : `seeded:${props.seed ?? ""}`} {...props} />;
}
export { TourScreen };

function TourScreenInner({ daily = false, seed, onSeed, onState }: TourScreenProps) {
  const [booted] = useState(() => boot(daily, seed));
  const [run, dispatch] = useReducer(reducer, booted.run);
  const [conflict, setConflict] = useState(booted.conflict);
  /** Bumped to rebuild the HoleView from the run state (play on, new run). */
  const [epoch, setEpoch] = useState(0);
  /** The run as it was when the ball in the air was hit (see the reveal rules above). */
  const [frozen, setFrozen] = useState<RunState | null>(null);
  const [viewIdx, setViewIdx] = useState<number | null>(null);
  const [seenCards, setSeenCards] = useState<string[]>([]);
  /** `${seed}:${idx}` of a hole finished in this session: its stars pop and chime. */
  const [justFinished, setJustFinished] = useState<string | null>(null);
  /** The run ended in this session: the summary celebrates. */
  const [freshEnd, setFreshEnd] = useState(false);
  const [confirmPick, setConfirmPick] = useState(false);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const [activeControl, setActiveControl] = useState(0);
  const [seedDraft, setSeedDraft] = useState("");
  const root = useRef<HTMLDivElement>(null);

  // Mirror every new state to storage (and to onState, the latest callback).
  const onStateRef = useRef(onState);
  useEffect(() => {
    onStateRef.current = onState;
  });
  useEffect(() => {
    if (run) saveRun(run);
    if (run && !run.daily && runOver(run)) markBagSeen(run.seed);
    if (run) onStateRef.current?.(run);
  }, [run]);

  // Report the seeded run's seed (the latest callback, without re-firing on every render).
  const onSeedRef = useRef(onSeed);
  useEffect(() => {
    onSeedRef.current = onSeed;
  });
  const liveSeed = run && !run.daily ? run.seed : null;
  useEffect(() => {
    if (liveSeed) onSeedRef.current?.(liveSeed);
  }, [liveSeed]);

  const plan = run ? planFor(run.seed, run.daily) : null;
  const view = frozen ?? run;

  const resetUi = () => {
    setEpoch((e) => e + 1);
    setFrozen(null);
    setViewIdx(null);
    setJustFinished(null);
    setFreshEnd(false);
    setConfirmPick(false);
    setConfirmQuit(false);
    setConflict(null);
  };
  const begin = (p: TourPlan | null) => {
    if (!p) return;
    sfx.unlock();
    // A seed whose Bag this browser has already seen replays unscored (it can't answer a challenge).
    dispatch({ type: "start", tour: startOf(p), scored: p.daily || !bagSeen(p.seed) });
    resetUi();
  };
  const newTour = () => begin(planFor(randomTourSeed(), false));
  const scrollTop = () => {
    const el = root.current;
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  };

  /* ----- No run: the lobby ----- */
  if (!run || !plan || !view) {
    const startSeed = (s: string) => {
      const clean = s.trim().toLowerCase();
      if (isTourSeed(clean)) begin(planFor(clean, false));
    };
    return (
      <div ref={root} className="gd-rise rounded-2xl border border-white/10 bg-[radial-gradient(120%_80%_at_50%_0%,#064e3b99,transparent_70%)] p-6 sm:p-10">
        <p className="font-mono text-[11px] tracking-[0.3em] text-emerald-300/70 uppercase">Nine holes · three courses · one Bag</p>
        <h2 className="mt-2 text-4xl font-bold tracking-tight text-white sm:text-5xl">The Grand Tour</h2>
        <p className="mt-4 max-w-2xl text-white/70">
          Play Cartesian Links, Polar Dunes and the Back Nine in one run. Some hidden constants live in your{" "}
          <span className="text-amber-200">Bag</span> (<span style={{ color: BAG_COLORS.carry }}>?carry</span>,{" "}
          <span style={{ color: BAG_COLORS.slice }}>?slice</span>, <span style={{ color: BAG_COLORS.loft }}>?loft</span>): the same value on every hole
          they appear. Pin one down in your Notebook and it is pencilled in for the rest of the tour. Every third hole is a boss.
        </p>
        <ul className="mt-5 grid max-w-2xl gap-2 text-sm text-white/60 sm:grid-cols-3">
          <li className="rounded-lg border border-white/10 p-3">
            <StarRow stars={[true, true, true]} /> <span className="ml-1">three stars a hole: sink it, make par, call every ?</span>
          </li>
          <li className="rounded-lg border border-white/10 p-3">A stroke budget of total par + 6. Run dry and you can still play on, unscored.</li>
          <li className="rounded-lg border border-white/10 p-3">The Bag is revealed only when the tour is over.</li>
        </ul>
        {conflict && (
          <div className="mt-6 max-w-2xl rounded-xl border border-amber-300/30 bg-amber-300/5 p-4 text-sm text-white/70">
            You have tour <span className="font-mono text-white">#{conflict.seed}</span> in progress (hole {conflict.idx + 1}). The link is for{" "}
            <span className="font-mono text-white">#{booted.linkSeed}</span>.
            <div className="mt-3 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => {
                  dispatch({ type: "load", state: conflict });
                  resetUi();
                }}
                className="rounded-lg border border-white/15 px-4 py-2 text-white/80 hover:text-white"
              >
                Resume #{conflict.seed}
              </button>
              <button
                type="button"
                onClick={() => booted.linkSeed && begin(planFor(booted.linkSeed, false))}
                className="rounded-lg bg-amber-400 px-4 py-2 font-semibold text-black hover:bg-amber-300"
              >
                Play #{booted.linkSeed} (ends the other run)
              </button>
            </div>
          </div>
        )}
        <div className="mt-8 flex flex-wrap items-center gap-3">
          {!conflict && (
            <button
              type="button"
              onClick={newTour}
              autoFocus
              className="rounded-xl bg-emerald-500 px-6 py-3 font-semibold text-black transition hover:bg-emerald-400 active:scale-95 motion-reduce:active:scale-100"
            >
              Start a new tour →
            </button>
          )}
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              startSeed(seedDraft);
            }}
          >
            <input
              value={seedDraft}
              onChange={(e) => setSeedDraft(e.target.value)}
              placeholder="tour code"
              aria-label="Tour code"
              maxLength={12}
              spellCheck={false}
              autoComplete="off"
              className="w-28 rounded-lg border border-white/15 bg-black/40 px-3 py-2 font-mono text-sm text-white placeholder:text-white/25"
            />
            <button
              type="submit"
              disabled={!isTourSeed(seedDraft.trim().toLowerCase())}
              className="rounded-lg border border-white/15 px-4 py-2 text-sm text-white/70 hover:text-white disabled:opacity-40"
            >
              Play code
            </button>
          </form>
        </div>
      </div>
    );
  }

  const keys = tourKeys(plan);
  const over = runOver(run);
  const header = (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-baseline gap-3">
        <h2 className="font-mono text-sm tracking-widest text-white uppercase">{run.daily ? "Daily Tour" : "Grand Tour"}</h2>
        <span className="rounded bg-white/5 px-2 py-0.5 font-mono text-xs text-white/50">{run.daily ? run.seed : `#${run.seed}`}</span>
      </div>
      {!over &&
        (confirmQuit ? (
          <span className="flex items-center gap-2 font-mono text-xs text-white/60">
            End this tour now?
            <button
              type="button"
              onClick={() => {
                dispatch({ type: "abandon" });
                setConfirmQuit(false);
                setFreshEnd(true);
                setFrozen(null);
              }}
              className="rounded border border-rose-300/40 px-2 py-1 text-rose-200 hover:text-rose-100"
            >
              Yes, end it
            </button>
            <button type="button" onClick={() => setConfirmQuit(false)} className="rounded border border-white/15 px-2 py-1 hover:text-white">
              Keep playing
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmQuit(true)}
            disabled={!!frozen}
            className="rounded border border-white/10 px-2 py-1 font-mono text-xs text-white/40 hover:text-white/70 disabled:opacity-40"
          >
            End tour
          </button>
        ))}
    </div>
  );

  /* ----- The run is over: the summary ----- */
  if (over) {
    const holes = plan.slots.map((_, i) => okHole(cachedHole(plan, i)));
    return (
      <div ref={root}>
        {header}
        <TourMap slots={plan.slots} view={run} viewing={null} bagKeys={keys} reveal={bagReveal(run)} />
        <div className="mt-6">
          <RunSummary
            state={run}
            holes={holes}
            fresh={freshEnd}
            onNewTour={run.daily ? undefined : newTour}
            onReplay={run.daily ? undefined : () => begin(planFor(run.seed, false))}
            onNextDaily={
              run.daily
                ? () => {
                    const d = localDate();
                    const stored = readDailyTour(d);
                    const p = planFor(d, true);
                    if (stored && consistent(stored, p)) {
                      dispatch({ type: "load", state: stored });
                      resetUi();
                    } else begin(p);
                  }
                : undefined
            }
          />
        </div>
      </div>
    );
  }

  /* ----- Playing ----- */
  const idx = run.idx;
  const cur = run.holes[idx];
  const reviewing = viewIdx !== null && viewIdx !== idx && run.holes[viewIdx]?.done ? viewIdx : null;
  const shownIdx = reviewing ?? idx;
  const gen = cachedHole(plan, shownIdx);
  const th = okHole(gen);
  const cardKey = `${run.seed}:${idx}`;
  const showCard = reviewing === null && idx % 3 === 0 && !cur.done && cur.shots.length === 0 && !seenCards.includes(cardKey);

  const notebook = (
    <Notebook
      keys={keys}
      notebook={run.notebook}
      confirmed={Object.fromEntries(keys.map((k) => [k, !!view.notebook[k]?.confirmed]))}
      current={th ? Object.values(th.bagUsed) : []}
      holesOf={holesOfKeys(plan)}
      reveal={null}
      onGuess={(k, value) => dispatch({ type: "setGuess", label: bagLabel(k), value })}
    />
  );

  let body: React.ReactNode;
  if (!th) {
    body = (
      <div className="rounded-2xl border border-rose-300/30 bg-rose-300/5 p-6 text-sm text-white/70">
        <p className="font-semibold text-rose-200">This hole couldn’t be built.</p>
        <p className="mt-1 font-mono text-xs text-white/50">{(gen as Error).message}</p>
        {!run.daily && (
          <button type="button" onClick={newTour} className="mt-4 rounded-lg bg-emerald-500 px-4 py-2 font-semibold text-black">
            Start a new tour
          </button>
        )}
      </div>
    );
  } else if (showCard) {
    body = (
      <CourseCard
        course={Math.floor(idx / 3)}
        slots={plan.slots.slice(idx, idx + 3)}
        onStart={() => {
          sfx.unlock();
          sfx.tick(0.8);
          setSeenCards((s) => [...s, cardKey]);
        }}
      />
    );
  } else {
    const h = run.holes[shownIdx];
    const isLive = reviewing === null;
    const holeKey = `${run.seed}:${shownIdx}`;
    const bagLabels = Object.keys(th.bagUsed);
    const facts = th;
    const locked: Record<string, boolean> = {};
    const colors: Record<string, string> = {};
    for (const [label, k] of Object.entries(th.bagUsed)) {
      colors[label] = BAG_COLORS[k];
      if (view.notebook[k]?.confirmed) locked[label] = true;
    }
    const guessState = {
      guesses: holeGuesses(run, shownIdx, facts),
      setGuess: isLive ? (label: string, value: string) => dispatch({ type: "setGuess", label, value }) : () => {},
      locked,
      colors,
    };
    const boss = isBoss(th.level) ? th.level.boss : null;
    const last = idx === run.holes.length - 1;
    const next = () => {
      sfx.unlock();
      if (!run.holes[idx].done || run.phase !== "playing") return;
      dispatch({ type: "next" });
      setJustFinished(null);
      setConfirmPick(false);
      if (last) setFreshEnd(true);
      else if (plan.slots[idx + 1]?.boss) setTimeout(() => sfx.bossSting(), 200);
      scrollTop();
    };
    const minCharge = th.level.par + 2;

    body = (
      <>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          {boss ? (
            <div className="gd-rise flex min-w-0 items-center gap-3 rounded-xl border border-amber-300/30 bg-amber-300/[0.06] px-3 py-2">
              <span className="text-2xl text-amber-300" aria-hidden="true">
                ♛
              </span>
              <div className="min-w-0">
                <p className="font-mono text-[11px] tracking-widest text-amber-200 uppercase">
                  Boss hole{boss.signature ? " · Signature" : ""}
                </p>
                <p className="text-sm text-white/75">{boss.blurb}</p>
              </div>
            </div>
          ) : (
            <p className="font-mono text-xs text-white/45">
              {th.course} · {th.role === "intro" ? "warm-up" : "the twist"}
              {bagLabels.length > 0 && (
                <>
                  {" · uses "}
                  {Object.entries(th.bagUsed).map(([label, k]) => (
                    <span key={k} className="ml-1 inline-flex items-center gap-1" style={{ color: BAG_COLORS[k] }}>
                      <BagIcon k={k} />
                      {label}
                    </span>
                  ))}
                </>
              )}
            </p>
          )}
          {isLive ? (
            !cur.done &&
            run.phase === "playing" &&
            (confirmPick ? (
              <span className="flex flex-wrap items-center gap-2 font-mono text-xs text-white/60">
                Pick up? Scores {PICKED_UP} and uses at least {minCharge} of your budget.
                <button
                  type="button"
                  onClick={() => {
                    dispatch({ type: "finishHole", hole: th });
                    setJustFinished(holeKey);
                    setConfirmPick(false);
                  }}
                  className="rounded border border-rose-300/40 px-2 py-1 text-rose-200 hover:text-rose-100"
                >
                  Pick up
                </button>
                <button type="button" onClick={() => setConfirmPick(false)} className="rounded border border-white/15 px-2 py-1 hover:text-white">
                  Keep going
                </button>
              </span>
            ) : (
              <button
                type="button"
                disabled={!!frozen}
                onClick={() => setConfirmPick(true)}
                className="rounded border border-white/10 px-2 py-1 font-mono text-xs text-white/45 hover:text-white/75 disabled:opacity-40"
              >
                Pick up
              </button>
            ))
          ) : (
            <button
              type="button"
              onClick={() => setViewIdx(null)}
              className="rounded-lg border border-emerald-300/40 px-3 py-1.5 font-mono text-xs text-emerald-200 hover:text-emerald-100"
            >
              Reviewing hole {shownIdx + 1} · back to hole {idx + 1} →
            </button>
          )}
        </div>
        <HoleView
          key={isLive ? `${holeKey}:${run.daily}:${epoch}` : `review:${holeKey}:${epoch}`}
          hole={th.hole}
          title={`Hole ${shownIdx + 1}: ${th.level.name}${boss ? " ♛" : ""}`}
          initial={initOf(h)}
          onSwing={
            isLive
              ? (r) => {
                  setFrozen((f) => f ?? run);
                  if (r.ended) setJustFinished(holeKey);
                  setConfirmPick(false);
                  dispatch({ type: "swing", hole: th, shot: r.shot });
                }
              : undefined
          }
          onFlightDone={() => setFrozen(null)}
          guessState={guessState}
          veiled={bagLabels}
          pickedUp={h.done && !sunkOf(h)}
          noExplore
          hideDetective
          initialActiveControl={activeControl}
          onActiveControl={setActiveControl}
          onNext={isLive ? next : () => setViewIdx(null)}
          nextLabel={isLive ? (last ? "Finish the tour →" : "Next hole →") : `Back to hole ${idx + 1} →`}
          roundNote={h.done ? <HoleEnd h={h} th={th} pop={isLive && justFinished === holeKey} left={budgetLeft(run)} scored={run.scored} /> : null}
        />
      </>
    );
  }

  return (
    <div ref={root}>
      {header}
      <TourMap
        slots={plan.slots}
        view={view}
        viewing={reviewing}
        onPick={frozen ? undefined : (i) => setViewIdx(i === idx ? null : i)}
        bagKeys={keys}
        reveal={null}
      />
      <div className="mt-6">{body}</div>
      {!showCard && th && <div className="mt-6">{notebook}</div>}
      {view.phase === "busted" && (
        <BustedDialog
          budget={run.budget}
          onPlayOn={() => {
            dispatch({ type: "playOn" });
            setEpoch((e) => e + 1);
          }}
          onEnd={() => {
            dispatch({ type: "abandon" });
            setFreshEnd(true);
          }}
        />
      )}
    </div>
  );
}

/** The tour lines at the bottom of a finished hole's overlay: stars, Bag checks, budget. */
function HoleEnd({ h, th, pop, left, scored }: { h: RunHole; th: TourHole; pop: boolean; left: number; scored: boolean }) {
  const checks = Object.entries(th.bagUsed);
  return (
    <div className="space-y-3">
      <StarRow stars={h.stars} size="lg" pop={pop} delay={pop ? 350 : 0} />
      {checks.length > 0 && (
        <ul className="space-y-0.5 text-xs">
          {checks.map(([label, k]) => (
            <li key={k} style={{ color: BAG_COLORS[k] }}>
              {label}{" "}
              {h.bagChecks?.[k] ? (
                <span className="text-emerald-300">✓ confirmed in your Notebook</span>
              ) : (
                <span className="text-white/45">not confirmed yet (it stays secret until the tour ends)</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-white/45">{scored ? `${Math.max(0, left)} strokes left in the budget.` : "Playing on, unscored."}</p>
    </div>
  );
}

/** Out of budget: play on unscored (no permadeath) or end the tour. */
function BustedDialog({ budget, onPlayOn, onEnd }: { budget: number; onPlayOn: () => void; onEnd: () => void }) {
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    btn.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="gd-fade-in fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]" role="dialog" aria-modal="true" aria-labelledby="gd-busted">
      <div className="gd-pop-in w-full max-w-md rounded-2xl border border-white/10 bg-[#111] p-6 text-center shadow-xl">
        <p className="text-4xl" aria-hidden="true">
          ⛳
        </p>
        <h3 id="gd-busted" className="mt-2 text-2xl font-bold text-white">
          Out of strokes
        </h3>
        <p className="mt-2 text-sm text-white/60">
          You have used the whole budget of {budget} strokes, so the scored tour ends here. You can keep playing to finish the course and fill your
          Notebook; the rest of the tour won’t count.
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-3">
          <button ref={btn} type="button" onClick={onPlayOn} className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-black hover:bg-emerald-400">
            Play on, unscored
          </button>
          <button type="button" onClick={onEnd} className="rounded-lg border border-white/15 px-4 py-2 text-sm text-white/70 hover:text-white">
            End the tour
          </button>
        </div>
      </div>
    </div>
  );
}
