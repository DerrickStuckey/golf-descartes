// Grand Tour run tests: reducer transitions, budget, Notebook confirmation, stars, storage
// validation, and tour seeding. `npm test` (node:test; see scripts/ts-hooks.mjs).

import { test } from "node:test";
import assert from "node:assert/strict";
import type { FlightShot } from "../app/engine/types";
import { MAX_SHOTS, PICKED_UP } from "../app/types";
import { BAG, BAG_KEYS, bagKeyOfLabel, bagOpts, isBag, rollBag } from "../app/run/bag";
import {
  RUN_EXTRA, bagReveal, budgetLeft, holeGuesses, runReducer, runScore, starCount, startRun,
  type HoleFacts, type RunAction, type RunState, type TourStart,
} from "../app/run/run";
import { parseRun } from "../app/run/storage";
import { TOUR_HOLES, holeTruth, isTourSeed, planTour, randomTourSeed, tourBag, tourHole } from "../app/run/tour";
import { mulberry32 } from "../app/levels";
import { FLIGHT_LEVELS } from "../app/holes/flight";

const bag = { carry: 1.5, slice: -0.4, loft: 1 };
const pars = [2, 3, 3, 4, 4, 3, 3, 5, 5];
const tour: TourStart = { seed: "abcdef", daily: false, bag, holes: pars.map((par) => ({ level: { par } })) };

/** Hole i: one per-hole constant ?₁ = 2 and, on odd holes, ?loft (the bag's loft, 1). */
const facts = (i: number): HoleFacts => ({
  i,
  level: { par: pars[i] },
  hole: { hidden: [{ label: "?₁", value: 2 }, ...(i % 2 ? [{ label: "?loft", value: bag.loft }] : [])] },
});
const shot = (status: FlightShot["status"], penalty?: number): FlightShot => ({
  settings: { values: { a: 1, b: 2 }, fns: {} },
  landing: { x: 1, y: 2 },
  status,
  ...(penalty ? { penalty } : {}),
});
const run = (s: RunState, ...actions: RunAction[]) => actions.reduce(runReducer, s);
const swing = (i: number, status: FlightShot["status"], penalty?: number): RunAction => ({ type: "swing", hole: facts(i), shot: shot(status, penalty) });

test("start: budget is Σ par + 6, nine empty holes", () => {
  const s = startRun(tour);
  assert.equal(s.budget, pars.reduce((a, b) => a + b, 0) + RUN_EXTRA);
  assert.equal(s.holes.length, 9);
  assert.equal(s.phase, "playing");
  assert.equal(s.scored, true);
  assert.equal(bagReveal(s), null);
});

test("swing records shots and penalties; sinking finishes the hole with stars", () => {
  let s = run(startRun(tour), swing(0, "water", 1), swing(0, "ok"));
  assert.equal(s.holes[0].strokes, 3);
  assert.equal(s.holes[0].done, false);
  s = run(s, swing(0, "in"));
  assert.equal(s.holes[0].done, true);
  assert.equal(s.holes[0].score, 4);
  assert.deepEqual(s.holes[0].stars, [true, false, false]);
  // Further swings on a finished hole are ignored; stale hole indices too.
  assert.equal(run(s, swing(0, "ok")), s);
  assert.equal(run(s, swing(3, "ok")), s);
});

test("par star and detective star (per-hole constants only)", () => {
  const s = run(startRun(tour), { type: "setGuess", label: "?₁", value: "2" }, swing(0, "ok"), swing(0, "in"));
  assert.deepEqual(s.holes[0].stars, [true, true, true]);
  assert.equal(starCount(s), 3);
  const miss = run(startRun(tour), { type: "setGuess", label: "?₁", value: "2.5" }, swing(0, "in"));
  assert.deepEqual(miss.holes[0].stars, [true, true, false]);
});

test("MAX_SHOTS ends the hole unsunk (picked up)", () => {
  let s = startRun(tour);
  for (let k = 0; k < MAX_SHOTS; k++) s = run(s, swing(0, "ok"));
  assert.equal(s.holes[0].done, true);
  assert.equal(s.holes[0].score, PICKED_UP);
  assert.deepEqual(s.holes[0].stars, [false, false, false]);
});

test("next advances only after the hole is done; last next ends the run and reveals the bag", () => {
  let s = run(startRun(tour), { type: "next" });
  assert.equal(s.idx, 0);
  for (let i = 0; i < 9; i++) s = run(s, swing(i, "in"), { type: "next" });
  assert.equal(s.phase, "done");
  assert.equal(s.idx, 8);
  assert.deepEqual(bagReveal(s), bag);
  assert.deepEqual(runScore(s), { score: 9, par: pars.reduce((a, b) => a + b, 0) });
});

test("notebook: bag guesses carry across holes, confirm on an exact hole end, then lock", () => {
  let s = run(startRun(tour), { type: "setGuess", label: "?loft", value: "1.0" });
  assert.deepEqual(s.notebook.loft, { guess: "1.0", confirmed: false });
  // Hole 0 doesn't use ?loft: no confirmation there, and the guess still carries.
  s = run(s, swing(0, "in"), { type: "next" });
  assert.equal(s.notebook.loft?.confirmed, false);
  assert.equal(holeGuesses(s, 1, facts(1))["?loft"], "1.0");
  assert.equal(holeGuesses(s, 0, facts(0))["?loft"], undefined);
  s = run(s, { type: "setGuess", label: "?₁", value: "2" }, swing(1, "in"));
  assert.equal(s.notebook.loft?.confirmed, true);
  assert.deepEqual(s.holes[1].bagChecks, { loft: true });
  assert.deepEqual(s.holes[1].stars, [true, true, true]);
  // Confirmed entries are locked.
  s = run(s, { type: "setGuess", label: "?loft", value: "7" });
  assert.equal(s.notebook.loft?.guess, "1.0");
  // The bag value itself is still not revealed mid-run.
  assert.equal(bagReveal(s), null);
});

test("detective needs every bag constant used on the hole confirmed", () => {
  const s = run(
    startRun(tour),
    swing(0, "in"),
    { type: "next" },
    { type: "setGuess", label: "?₁", value: "2" },
    { type: "setGuess", label: "?loft", value: "1.5" },
    swing(1, "in"),
  );
  assert.deepEqual(s.holes[1].stars, [true, true, false]);
  assert.deepEqual(s.holes[1].bagChecks, { loft: false });
  assert.equal(s.notebook.loft?.confirmed, false);
});

test("budget: running out busts the scored run; playOn continues unscored", () => {
  let s = startRun(tour);
  const budget = s.budget;
  // Hole 0 (par 2) charged 10 strokes: still budget left (32 - 10).
  for (let k = 0; k < MAX_SHOTS; k++) s = run(s, swing(0, "ok"));
  s = run(s, { type: "next" });
  assert.equal(budgetLeft(s), budget - 10);
  for (let k = 0; k < MAX_SHOTS; k++) s = run(s, swing(1, "ok"));
  s = run(s, { type: "next" });
  assert.equal(budgetLeft(s), budget - 20);
  while (s.phase === "playing") s = run(s, swing(s.idx, "water", 1));
  assert.equal(s.phase, "busted");
  assert.ok(budgetLeft(s) <= 0);
  // Busted: swings are ignored until the player plays on.
  assert.equal(run(s, swing(s.idx, "in")), s);
  s = run(s, { type: "playOn" });
  assert.equal(s.phase, "playing");
  assert.equal(s.scored, false);
  s = run(s, swing(s.idx, "in"));
  assert.equal(s.holes[s.idx].done, true);
  assert.equal(s.phase, "playing");
});

test("budget: exactly zero left is fine only when the run is complete", () => {
  const exact: TourStart = { ...tour, holes: [{ level: { par: 1 } }] };
  let s = startRun(exact); // budget 7
  for (let k = 0; k < 6; k++) s = run(s, { type: "swing", hole: { ...facts(0), level: { par: 1 } }, shot: shot("ok") });
  s = run(s, { type: "swing", hole: { ...facts(0), level: { par: 1 } }, shot: shot("in") });
  assert.equal(budgetLeft(s), 0);
  assert.equal(s.phase, "playing");
  // Same strokes with holes still to play: busted.
  let t = startRun(tour);
  for (let k = 0; k < 9; k++) t = run(t, swing(0, "water", 1));
  t = run(t, swing(0, "in"));
  assert.equal(t.holes[0].strokes, 19);
  t = run(t, { type: "next" });
  for (let k = 0; k < 9; k++) t = run(t, swing(1, "water", 1));
  assert.equal(t.phase, "playing");
  t = run(t, swing(1, "in"));
  assert.equal(budgetLeft(t), 0);
  assert.equal(t.phase, "busted");
});

test("finishHole picks up: unsunk, charged at least par + 2", () => {
  const s = run(startRun(tour), swing(0, "ok"), { type: "finishHole", hole: facts(0) });
  assert.equal(s.holes[0].done, true);
  assert.equal(s.holes[0].score, PICKED_UP);
  assert.equal(budgetLeft(s), s.budget - (pars[0] + 2));
  assert.equal(run(s, { type: "finishHole", hole: facts(0) }), s);
});

test("abandon ends the run and reveals the bag", () => {
  const s = run(startRun(tour), { type: "abandon" });
  assert.equal(s.phase, "abandoned");
  assert.deepEqual(bagReveal(s), bag);
  assert.equal(run(s, swing(0, "in")), s);
});

test("storage: parseRun round-trips a snapshot and rejects bad shapes", () => {
  const s = run(startRun(tour), { type: "setGuess", label: "?loft", value: "1" }, swing(0, "lost"), swing(0, "in"));
  const back = parseRun(JSON.parse(JSON.stringify(s)));
  assert.ok(back);
  assert.equal(back.holes[0].shots.length, 2);
  assert.ok(Number.isFinite(back.holes[0].shots[1].landing.x));
  assert.deepEqual(back.notebook, s.notebook);
  assert.deepEqual(back.holes[0].stars, s.holes[0].stars);
  for (const bad of [null, 3, "x", {}, { ...s, v: 2 }, { ...s, bag: { carry: 9 } }, { ...s, holes: [] }, { ...s, idx: 12 },
    { ...s, phase: "won" }, { ...s, seed: "<script>" }, { ...s, holes: s.holes.map((h) => ({ ...h, shots: "no" })) }]) {
    assert.equal(parseRun(bad), null);
  }
});

test("bag: rollBag draws allowed values; labels map back to keys", () => {
  const rng = mulberry32(7);
  for (let k = 0; k < 50; k++) assert.ok(isBag(rollBag(rng)));
  for (const k of BAG_KEYS) assert.equal(bagKeyOfLabel(`?${k}`), k);
  assert.equal(bagKeyOfLabel("?₁"), null);
  assert.equal(bagKeyOfLabel("?"), null);
  const lob = FLIGHT_LEVELS.find((l) => l.name === "Lob")!;
  assert.deepEqual(bagOpts(lob, { carry: 2, slice: 0.4, loft: 1.5 }), { pinned: { g: 1.5 }, labels: { g: "?loft" } });
  assert.ok((BAG.loft as readonly number[]).every((v) => lob.fixed.g.includes(v)));
});

test("tour: seeded plan and bag are deterministic; holes pin the bag and hide it at hole end", () => {
  const seed = randomTourSeed(mulberry32(3));
  assert.ok(isTourSeed(seed));
  assert.ok(isTourSeed("2026-12-02"));
  assert.ok(!isTourSeed("../../x"));
  assert.deepEqual(tourBag(seed), tourBag(seed));
  const plan = planTour(seed);
  assert.equal(plan.slots.length, TOUR_HOLES);
  assert.deepEqual(plan.slots.map((x) => x.role), ["intro", "twist", "boss", "intro", "twist", "boss", "intro", "twist", "boss"]);
  const i = plan.slots.findIndex((x) => x.level.bag);
  const a = tourHole(plan, i);
  const b = tourHole(plan, i);
  assert.deepEqual(a.hole.target, b.hole.target);
  for (const [local, key] of Object.entries(a.level.bag ?? {})) {
    assert.equal(a.hole.fixed[local], plan.bag[key as keyof typeof plan.bag]);
    assert.equal(a.bagUsed[`?${key}`], key);
  }
  for (const label of Object.keys(holeTruth(a))) assert.equal(bagKeyOfLabel(label), null);
});

test("tour: a date used as a seeded code never rebuilds that day's Daily Tour", () => {
  const date = "2026-12-03";
  const daily = planTour(date, { daily: true });
  const seeded = planTour(date);
  assert.ok(daily.daily && !seeded.daily);
  assert.deepEqual(tourBag(date, true), daily.bag);
  assert.notDeepEqual(tourHole(seeded, 0).hole.target, tourHole(daily, 0).hole.target);
});

test("startRun: a replay of a seen Bag can start unscored", () => {
  const tour = { seed: "abcdef", daily: false, bag: { carry: 1.25, slice: 0.5, loft: 1 }, holes: [{ level: { par: 3 } }] };
  assert.equal(startRun(tour).scored, true);
  assert.equal(startRun(tour, { scored: false }).scored, false);
});
