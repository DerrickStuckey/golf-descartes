// Grand Tour checks (loaded by scripts/verify.ts):
// - tour/build: for seeds 0..199, a random tour code from mulberry32(seed) builds all 9
//   holes; every hole pins its bag constants to the run's Bag (stable ?carry / ?slice /
//   ?loft labels, masked everywhere), its solution resolves "in", and it passes the full
//   collision sweep of scripts/checks/flight.ts (exactly one perfect setting, no rival basin).
// - tour/daily: the same for the next 60 Daily Tour dates (seed = days from today).
// - tour/bag-acceptance: every template that pins a bag key generates with EVERY value of
//   that key at a single-attempt acceptance rate ≥ 25% (the other bag keys drawn at random),
//   so a pinned Bag can never make a hole impossible. One (template, key, value) per seed.
//
// Only types are imported from ../verify (a runtime import would deadlock; see verify.ts).

import type { Check } from "../verify";
import { hashSeed, mulberry32 } from "../../app/levels";
import { localDate } from "../../app/store";
import { FLIGHT_LEVELS } from "../../app/holes/flight";
import { BOSS_LEVELS } from "../../app/holes/bosses";
import { generateFlightHole, hazardClearance } from "../../app/engine/generate";
import { samplePath } from "../../app/engine/flight";
import { resolveFlight } from "../../app/engine/hazards";
import { BAG, BAG_KEYS, bagKeyOfLabel, bagLabel, isBag, levelBag, type Bag, type BagKey } from "../../app/run/bag";
import { COURSES, TOUR_HOLES, buildTour, holeTruth, planTour, randomTourSeed, tourHole, type Tour } from "../../app/run/tour";
import { checkMasking, collisionSweep } from "./flight";

const TOUR_SEEDS = 200;
const DAILY_DATES = 60;
const ACCEPT_TRIALS = 80;
const ACCEPT_MIN = 0.25;

function checkTour(tour: Tour): string | null {
  if (!isBag(tour.bag)) return `bad bag ${JSON.stringify(tour.bag)}`;
  if (tour.holes.length !== TOUR_HOLES) return `${tour.holes.length} holes`;
  for (const th of tour.holes) {
    const where = `hole ${th.i + 1} (${th.level.name})`;
    const { level, hole } = th;
    if (th.course !== COURSES[Math.floor(th.i / 3)].name) return `${where}: course ${th.course}`;
    if ((th.i % 3 === 2) !== (th.role === "boss") || (th.role === "boss") !== th.boss) return `${where}: role ${th.role}`;
    const used = levelBag(level);
    for (const [local, key] of Object.entries(used)) {
      if (hole.fixed[local] !== tour.bag[key]) return `${where}: ${local} = ${hole.fixed[local]}, bag ${key} = ${tour.bag[key]}`;
      const h = hole.hidden.find((x) => x.name === local);
      if (!h || h.label !== bagLabel(key)) return `${where}: bag constant ${local} labelled ${h?.label ?? "(not hidden)"}`;
      if (th.bagUsed[h.label] !== key) return `${where}: bagUsed misses ${h.label}`;
    }
    for (const h of hole.hidden) {
      const k = bagKeyOfLabel(h.label);
      if (k && used[h.name] !== k) return `${where}: per-hole constant ${h.name} carries bag label ${h.label}`;
    }
    const truth = holeTruth(th);
    if (Object.keys(truth).some((l) => bagKeyOfLabel(l))) return `${where}: hole end would reveal a bag value`;
    const masked = checkMasking(level, hole);
    if (masked) return `${where}: ${masked}`;
    const path = samplePath(hole, hole.solution, {}, { flight: true });
    const clear = hazardClearance(hole.hazards, path, hole.target, level.radius);
    if (clear) return `${where}: clearance: ${clear}`;
    const r = resolveFlight(path, hole.hazards, hole.target, level.radius);
    if (r.status !== "in") return `${where}: solution resolves "${r.status}"`;
    if (level.pin && hole.pins?.[0] && (hole.pins[0].x !== hole.target.x || hole.pins[0].y !== hole.target.y)) return `${where}: pins[0] is not the target`;
    const sweep = collisionSweep(level, hole, false);
    if (sweep) return `${where}: ${sweep}`;
  }
  return null;
}

const buildCheck: Check = {
  name: "tour/build",
  run(seed) {
    if (seed >= TOUR_SEEDS) return null;
    const code = randomTourSeed(mulberry32(seed));
    const plan = planTour(code);
    const again = planTour(code);
    if (JSON.stringify(plan.bag) !== JSON.stringify(again.bag) || plan.slots.some((s, i) => s.level !== again.slots[i].level)) {
      return `${code}: plan is not deterministic`;
    }
    const err = checkTour(buildTour(code));
    return err && `${code}: ${err}`;
  },
};

const dailyCheck: Check = {
  name: "tour/daily",
  run(seed) {
    if (seed >= DAILY_DATES) return null;
    const d = new Date();
    d.setDate(d.getDate() + seed);
    const date = localDate(d);
    const daily = buildTour(date, { daily: true });
    const err = checkTour(daily);
    if (err) return `${date}: ${err}`;
    // A seeded tour whose code is the date must not rebuild (and so spoil) the Daily Tour.
    const seeded = tourHole(planTour(date), 0);
    const t0 = daily.holes[0].hole.target;
    if (seeded.hole.target.x === t0.x && seeded.hole.target.y === t0.y) return `${date}: seeded tour '${date}' matches the Daily Tour`;
    return null;
  },
};

type Combo = { level: (typeof FLIGHT_LEVELS)[number]; local: string; key: BagKey; value: number };
const COMBOS: Combo[] = [];
for (const level of [...FLIGHT_LEVELS, ...BOSS_LEVELS]) {
  for (const [local, key] of Object.entries(levelBag(level))) {
    for (const value of BAG[key]) COMBOS.push({ level, local, key, value });
  }
}

const acceptanceCheck: Check = {
  name: "tour/bag-acceptance",
  run(seed) {
    const c = COMBOS[seed];
    if (!c) return null;
    const used = levelBag(c.level);
    let ok = 0;
    for (let n = 0; n < ACCEPT_TRIALS; n++) {
      const rng = mulberry32(hashSeed(`accept|${c.level.name}|${c.key}|${c.value}|${n}`));
      const bag = {} as Bag;
      for (const k of BAG_KEYS) bag[k] = BAG[k][Math.floor(rng() * BAG[k].length)];
      bag[c.key] = c.value;
      const pinned = Object.fromEntries(Object.entries(used).map(([l, k]) => [l, bag[k]]));
      try {
        generateFlightHole(c.level, rng, { pinned, attempts: 1 });
        ok++;
      } catch {
        /* rejected attempt */
      }
    }
    const rate = ok / ACCEPT_TRIALS;
    return rate >= ACCEPT_MIN ? null : `${c.level.name} ${c.local} = ${c.key} ${c.value}: acceptance ${(100 * rate).toFixed(0)}% < ${100 * ACCEPT_MIN}%`;
  },
};

export const checks: Check[] = [buildCheck, dailyCheck, acceptanceCheck];
