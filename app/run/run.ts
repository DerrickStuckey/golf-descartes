// The Grand Tour run: a pure reducer over RunState. TourScreen drives it with useReducer
// and mirrors every new state to storage.ts, so a run resumes mid-hole.
//
// Rules:
// - Budget = Σ par + RUN_EXTRA strokes. Running out ends the SCORED run (phase "busted");
//   the player may then "playOn" unscored (no permadeath for learners).
//   A hole is charged its strokes (penalties included); a picked-up hole is charged at
//   least par + 2, so picking up early never saves budget.
// - Guesses for per-hole labels live on the hole. Guesses for Bag labels (?carry, ?slice,
//   ?loft) live in the Notebook, keyed by bag key, so they carry across holes.
// - A Notebook guess becomes confirmed when a hole that uses that bag constant finishes
//   and guessVerdict(guess, value) is "exact". A confirmed entry is locked and auto-fills
//   that label's GuessBox on later holes (holeGuesses).
// - Bag values are revealed only when the run is over (bagReveal); a hole's end reveals
//   only per-hole constants (tour.ts holeTruth) plus confirmed / not yet per bag guess.
// - Stars: [sunk, par (sunk in ≤ par strokes), detective (every per-hole constant called
//   exactly AND every bag constant used on the hole confirmed)].
//
// The hole's facts (par, hidden constants, bag labels) are passed with each action that
// needs them, so the reducer never regenerates holes. Plain TS (node strip-types).

import { MAX_SHOTS, PICKED_UP } from "../types";
import type { FlightShot } from "../engine/types";
import { guessVerdict, parseGuess } from "../engine/guess";
import { bagKeyOfLabel, bagLabel, type Bag, type BagKey } from "./bag";

export const RUN_EXTRA = 6;
/** Longest guess string kept (anything longer is truncated). */
export const GUESS_MAX = 32;

export type Stars = [sunk: boolean, par: boolean, detective: boolean];
export type RunHole = {
  shots: FlightShot[];
  /** Guesses for this hole's per-hole labels (bag labels live in the Notebook). */
  guesses: Record<string, string>;
  /** Strokes taken, penalties included. */
  strokes: number;
  done: boolean;
  /** Final score once done: strokes if sunk, else PICKED_UP. */
  score: number | null;
  stars: Stars | null;
  /** At hole end, per bag key used on the hole: whether its Notebook guess is confirmed. */
  bagChecks?: Partial<Record<BagKey, boolean>>;
};
export type NotebookEntry = { guess: string; confirmed: boolean };
export type Notebook = Partial<Record<BagKey, NotebookEntry>>;
export type RunPhase = "playing" | "busted" | "done" | "abandoned";

export type RunState = {
  v: 1;
  seed: string;
  daily: boolean;
  bag: Bag;
  idx: number;
  pars: number[];
  holes: RunHole[];
  notebook: Notebook;
  budget: number;
  /** False once the player chose to play on after running out of budget. */
  scored: boolean;
  phase: RunPhase;
};

/** What the reducer needs to know about the hole being played (a TourHole satisfies this). */
export type HoleFacts = {
  i: number;
  level: { par: number };
  hole: { hidden: readonly { label: string; value: number }[] };
};

/** Enough of a Tour to start a run (a Tour satisfies this). */
export type TourStart = { seed: string; daily: boolean; bag: Bag; holes: readonly { level: { par: number } }[] };

export type RunAction =
  /** scored: false starts an unscored replay (e.g. of a seed whose Bag was already revealed). */
  | { type: "start"; tour: TourStart; scored?: boolean }
  | { type: "swing"; hole: HoleFacts; shot: FlightShot }
  | { type: "finishHole"; hole: HoleFacts }
  | { type: "setGuess"; label: string; value: string }
  | { type: "next" }
  | { type: "playOn" }
  | { type: "abandon" };

const emptyHole = (): RunHole => ({ shots: [], guesses: {}, strokes: 0, done: false, score: null, stars: null });
const strokesOf = (shots: readonly FlightShot[]) => shots.reduce((a, s) => a + 1 + (s.penalty ?? 0), 0);
const sunkOf = (h: Pick<RunHole, "shots">) => h.shots.some((s) => s.status === "in");

export function startRun(tour: TourStart, opts: { scored?: boolean } = {}): RunState {
  const pars = tour.holes.map((h) => h.level.par);
  return {
    v: 1,
    seed: tour.seed,
    daily: tour.daily,
    bag: { ...tour.bag },
    idx: 0,
    pars,
    holes: pars.map(emptyHole),
    notebook: {},
    budget: pars.reduce((a, p) => a + p, 0) + RUN_EXTRA,
    scored: opts.scored ?? true,
    phase: "playing",
  };
}

/** Budget strokes a hole uses: its strokes, or at least par + 2 for a picked-up hole. */
export function holeCharge(h: RunHole, par: number): number {
  return h.done && !sunkOf(h) ? Math.max(h.strokes, par + 2) : h.strokes;
}
export const strokesUsed = (s: RunState) => s.holes.reduce((a, h, i) => a + holeCharge(h, s.pars[i]), 0);
export const budgetLeft = (s: RunState) => s.budget - strokesUsed(s);
export const allDone = (s: RunState) => s.holes.every((h) => h.done);
export const runOver = (s: RunState) => s.phase === "done" || s.phase === "abandoned";
/** Σ score over finished holes, and Σ par over the same holes. */
export function runScore(s: RunState): { score: number; par: number } {
  let score = 0;
  let par = 0;
  s.holes.forEach((h, i) => {
    if (h.done && h.score !== null) {
      score += h.score;
      par += s.pars[i];
    }
  });
  return { score, par };
}
export const starCount = (s: RunState) => s.holes.reduce((a, h) => a + (h.stars?.filter(Boolean).length ?? 0), 0);
/** The Bag's true values, only once the run is over (otherwise null: never spoil later holes). */
export const bagReveal = (s: RunState): Bag | null => (runOver(s) ? { ...s.bag } : null);

/** Bag labels a hole uses (?carry …) → key. */
export function bagLabelsOf(facts: Pick<HoleFacts, "hole">): Record<string, BagKey> {
  const out: Record<string, BagKey> = {};
  for (const h of facts.hole.hidden) {
    const k = bagKeyOfLabel(h.label);
    if (k) out[h.label] = k;
  }
  return out;
}

/**
 * Guesses for a hole's GuessContext, keyed by label: the hole's own guesses plus, for each
 * bag label, the Notebook guess (a confirmed value auto-fills). Pass the hole's facts to
 * limit bag labels to the ones it uses; omitted, every Notebook entry is included.
 */
export function holeGuesses(s: RunState, i = s.idx, facts?: Pick<HoleFacts, "hole">): Record<string, string> {
  const out: Record<string, string> = { ...(s.holes[i]?.guesses ?? {}) };
  const keys = facts ? Object.values(bagLabelsOf(facts)) : (Object.keys(s.notebook) as BagKey[]);
  for (const k of keys) {
    const e = s.notebook[k];
    if (e?.guess) out[bagLabel(k)] = e.guess;
  }
  return out;
}

const exact = (raw: string | undefined, value: number) => {
  const g = parseGuess(raw);
  return g !== null && guessVerdict(g, value) === "exact";
};

/** Finish hole `i`: score, Notebook confirmation, stars. */
function finish(s: RunState, facts: HoleFacts): RunState {
  const i = facts.i;
  const h = s.holes[i];
  const sunk = sunkOf(h);
  const notebook: Notebook = { ...s.notebook };
  const bagChecks: Partial<Record<BagKey, boolean>> = {};
  let perHoleExact = true;
  for (const c of facts.hole.hidden) {
    const key = bagKeyOfLabel(c.label);
    if (!key) {
      if (!exact(h.guesses[c.label], c.value)) perHoleExact = false;
      continue;
    }
    const e = notebook[key];
    if (e && !e.confirmed && exact(e.guess, c.value)) notebook[key] = { ...e, confirmed: true };
    bagChecks[key] = !!notebook[key]?.confirmed;
  }
  const bagOk = Object.values(bagChecks).every(Boolean);
  const detective = facts.hole.hidden.length > 0 && perHoleExact && bagOk;
  const stars: Stars = [sunk, sunk && h.strokes <= facts.level.par, detective];
  const done: RunHole = { ...h, done: true, score: sunk ? h.strokes : PICKED_UP, stars, bagChecks };
  return { ...s, notebook, holes: s.holes.map((x, j) => (j === i ? done : x)) };
}

/** After strokes change: a scored run that has run out of budget goes "busted". */
function checkBudget(s: RunState): RunState {
  if (!s.scored || s.phase !== "playing") return s;
  const left = budgetLeft(s);
  return left < 0 || (left === 0 && !allDone(s)) ? { ...s, phase: "busted" } : s;
}

/** Whether an action about hole `facts.i` applies to the current state. */
const live = (s: RunState, facts: HoleFacts) =>
  s.phase === "playing" && facts.i === s.idx && !!s.holes[s.idx] && !s.holes[s.idx].done;

export function runReducer(s: RunState, a: RunAction): RunState {
  switch (a.type) {
    case "start":
      return startRun(a.tour, { scored: a.scored });
    case "swing": {
      if (!live(s, a.hole)) return s;
      const h = s.holes[s.idx];
      const shots = [...h.shots, a.shot];
      let next: RunState = {
        ...s,
        holes: s.holes.map((x, j) => (j === s.idx ? { ...h, shots, strokes: strokesOf(shots) } : x)),
      };
      if (a.shot.status === "in" || shots.length >= MAX_SHOTS) next = finish(next, a.hole);
      return checkBudget(next);
    }
    case "finishHole":
      return live(s, a.hole) ? checkBudget(finish(s, a.hole)) : s;
    case "setGuess": {
      if (runOver(s) || !s.holes[s.idx]) return s;
      const value = String(a.value).slice(0, GUESS_MAX);
      const key = bagKeyOfLabel(a.label);
      if (key) {
        if (s.notebook[key]?.confirmed) return s;
        return { ...s, notebook: { ...s.notebook, [key]: { guess: value, confirmed: false } } };
      }
      const h = s.holes[s.idx];
      if (h.done) return s;
      return { ...s, holes: s.holes.map((x, j) => (j === s.idx ? { ...h, guesses: { ...h.guesses, [a.label]: value } } : x)) };
    }
    case "next": {
      if (s.phase !== "playing" || !s.holes[s.idx]?.done) return s;
      return s.idx + 1 < s.holes.length ? { ...s, idx: s.idx + 1 } : { ...s, phase: "done" };
    }
    case "playOn":
      return s.phase === "busted" ? { ...s, scored: false, phase: "playing" } : s;
    case "abandon":
      return runOver(s) ? s : { ...s, phase: "abandoned" };
  }
}
