// The Grand Tour: a seeded 9-hole run in three short themed courses. Each course goes
// intro → twist → boss: holes 1–3 Cartesian Links, 4–6 Polar Dunes, 7–9 Back Nine.
//
// Seeding (TOUR_SALT 'tour-v1'; the classic DAILY_SALT 'v1' is never touched):
// - the layout (which template fills which slot) uses `gt-tour-v1|<seed>|layout`;
// - the Bag uses its own stream, `gt-tour-v1|<seed>|bag`;
// - hole i uses mulberry32(hashSeed(`gt-tour-v1|<seed>|<i>|<k>`)), retrying k = 0..4 as
//   dailyHole does. generateFlightHole still runs its on-green / accept / full-grid
//   uniqueness / hazard checks, so every hole keeps exactly one perfect setting.
// The Daily Tour's seed is the local date (YYYY-MM-DD), and its streams carry a 'daily'
// part (`gt-tour-v1|daily|<date>|...`), so a seeded tour whose code is a date never
// rebuilds (and so never spoils) that day's Daily Tour.
//
// Plain TS only (runs under node --experimental-strip-types).

import { hashSeed, mulberry32, type Level } from "../levels";
import { FLIGHT_LEVELS } from "../holes/flight";
import { generateFlightHole, type FlightHole, type FlightOpts } from "../engine/generate";
import { BOSS_LEVELS } from "../holes/bosses";
import { bagKeyOfLabel, bagOpts, levelBag, rollBag, type Bag, type BagKey } from "./bag";

export const TOUR_SALT = "tour-v1";
export const TOUR_HOLES = 9;
export const TOUR_RETRIES = 5;

export const COURSES = [
  { name: "Cartesian Links", lesson: "The ball follows the formula. Trees stop it ON its curve." },
  { name: "Polar Dunes", lesson: "Turn the aim, wind the angle: every swing is a rotation." },
  { name: "Back Nine", lesson: "Every parabola has a twin: only one is inside the rope." },
] as const;
export type CourseName = (typeof COURSES)[number]["name"];
export type SlotRole = "intro" | "twist" | "boss";
const ROLES: readonly SlotRole[] = ["intro", "twist", "boss"];

/** Where the templates come from. Bosses fill each course's third slot. */
export type TourSources = {
  flights: readonly Level[];
  bosses: readonly Level[];
  /** Pin generator for moving-pin levels (level.pin); default: generateFlightHole's own (engine/pins). */
  pins?: FlightOpts["pins"];
};
export const DEFAULT_SOURCES: TourSources = { flights: FLIGHT_LEVELS, bosses: BOSS_LEVELS };

export type TourSlot = { i: number; level: Level; course: CourseName; role: SlotRole; boss: boolean };
/** The cheap part of a tour: the Bag and which template plays each hole (no generation yet). */
export type TourPlan = { seed: string; daily: boolean; bag: Bag; slots: TourSlot[] };

export type TourHole = TourSlot & {
  hole: FlightHole;
  /** Bag labels used on this hole (e.g. ?carry) → bag key. */
  bagUsed: Record<string, BagKey>;
};
export type Tour = Omit<TourPlan, "slots"> & { holes: TourHole[] };

export class TourError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TourError";
  }
}

/** A run's RNG stream: daily runs get their own 'daily' part, so seeds never collide. */
const tourRng = (seed: string, daily: boolean, ...parts: (string | number)[]) =>
  mulberry32(hashSeed([`gt-${TOUR_SALT}`, ...(daily ? ["daily"] : []), seed, ...parts].join("|")));

/** The run's Bag for a seed (its own RNG stream, independent of the holes). */
export const tourBag = (seed: string, daily = false): Bag => rollBag(tourRng(seed, daily, "bag"));

/** Pick uniformly among the candidates of lowest tier (ties broken by rng). */
function pickLowestTier(cands: readonly Level[], rng: () => number): Level | undefined {
  if (cands.length === 0) return undefined;
  const t = Math.min(...cands.map((l) => l.tier ?? 1));
  const low = cands.filter((l) => (l.tier ?? 1) === t);
  return low[Math.floor(rng() * low.length)];
}

/**
 * Lay out the 9 slots. Per course: intro = a lowest-tier template of that course, twist =
 * the lowest tier of the rest, boss = a boss template of that course. If a course runs
 * short, the gap is filled from other templates (bosses fall back to the course's
 * highest-tier template), so a tour always has 9 holes.
 */
export function planTour(seed: string, opts: { daily?: boolean; sources?: TourSources } = {}): TourPlan {
  const src = opts.sources ?? DEFAULT_SOURCES;
  const daily = !!opts.daily;
  const rng = tourRng(seed, daily, "layout");
  const slots: TourSlot[] = [];
  for (const course of COURSES) {
    const own = src.flights.filter((l) => l.course === course.name);
    const used = new Set<Level>();
    for (const role of ROLES) {
      let level: Level | undefined;
      if (role === "boss") {
        const bosses = src.bosses.filter((l) => l.course === course.name);
        level = bosses.length ? bosses[Math.floor(rng() * bosses.length)] : undefined;
        if (!level && own.length) level = [...own].sort((a, b) => (b.tier ?? 1) - (a.tier ?? 1))[0];
      } else {
        level = pickLowestTier(own.filter((l) => !used.has(l)), rng);
        const prevTier = slots.length ? (slots[slots.length - 1].level.tier ?? 1) : 1;
        level ??= pickLowestTier(src.flights.filter((l) => !used.has(l) && (l.tier ?? 1) >= prevTier), rng);
      }
      level ??= src.flights[Math.floor(rng() * src.flights.length)];
      if (!level) throw new TourError("no templates to build a tour from");
      used.add(level);
      slots.push({ i: slots.length, level, course: course.name, role, boss: role === "boss" && src.bosses.includes(level) });
    }
  }
  return { seed, daily, bag: tourBag(seed, daily), slots };
}

/** Generate one hole of a planned tour (seeded; retries k = 0..TOUR_RETRIES-1). */
export function tourHole(plan: TourPlan, i: number, sources: TourSources = DEFAULT_SOURCES): TourHole {
  const slot = plan.slots[i];
  if (!slot) throw new TourError(`tour has no hole ${i}`);
  const { pinned, labels } = bagOpts(slot.level, plan.bag);
  const bagUsed: Record<string, BagKey> = {};
  for (const [local, key] of Object.entries(levelBag(slot.level))) bagUsed[labels[local]] = key;
  let err: unknown;
  for (let k = 0; k < TOUR_RETRIES; k++) {
    try {
      const hole = generateFlightHole(slot.level, tourRng(plan.seed, plan.daily, i, k), {
        pinned,
        labels,
        ...(slot.level.pin && sources.pins ? { pins: sources.pins } : {}),
      });
      return { ...slot, hole, bagUsed };
    } catch (e) {
      err = e;
    }
  }
  throw new TourError(`tour ${plan.seed} hole ${i + 1} (${slot.level.name}): ${(err as Error)?.message ?? err}`);
}

/** Build a whole tour: plan plus all 9 holes. Deterministic in (seed, sources). */
export function buildTour(seed: string, opts: { daily?: boolean; sources?: TourSources } = {}): Tour {
  const plan = planTour(seed, opts);
  const holes = plan.slots.map((_, i) => tourHole(plan, i, opts.sources));
  return { seed: plan.seed, daily: plan.daily, bag: plan.bag, holes };
}

/** The Daily Tour for a local date (YYYY-MM-DD). */
export const dailyTour = (date: string, sources?: TourSources) => buildTour(date, { daily: true, sources });

/**
 * True values to reveal when a tour hole ends: per-hole constants only. Bag constants
 * stay hidden until the run is over (their Notebook entries show confirmed / not yet).
 */
export function holeTruth(th: Pick<TourHole, "hole">): Record<string, number> {
  return Object.fromEntries(th.hole.hidden.filter((h) => !bagKeyOfLabel(h.label)).map((h) => [h.label, h.value]));
}

/** Σ par over the tour's holes. */
export const tourPar = (t: { holes: readonly { level: Level }[] }) => t.holes.reduce((a, h) => a + h.level.par, 0);

const B32 = "abcdefghijkmnpqrstuvwxyz23456789";
/** A fresh random tour seed: 6 characters from an unambiguous 32-letter alphabet. */
export function randomTourSeed(rand: () => number = Math.random): string {
  let s = "";
  for (let i = 0; i < 6; i++) s += B32[Math.floor(rand() * 32)];
  return s;
}
/** Whether a string is a plausible tour seed (a random code or a YYYY-MM-DD date). */
export const isTourSeed = (s: unknown): s is string =>
  typeof s === "string" && (/^[a-km-np-z2-9]{4,12}$/.test(s) || /^\d{4}-\d{2}-\d{2}$/.test(s));
