// The Bag: hidden constants that belong to the whole Grand Tour run, not to one hole.
//
// A Tour template declares `level.bag = { localConst: bagKey }` (e.g. Lob's g is the run's
// loft). generateFlightHole then receives `pinned = { localConst: bag[bagKey] }`, so that
// constant is not re-rolled, while every other (per-hole) constant still rolls per hole.
// Bag constants are masked with stable labels across the run (?carry, ?slice, ?loft)
// through generateFlightHole's `labels` option, which feeds substitute()'s mask map.
//
// Plain TS only (runs under node --experimental-strip-types).

import type { Env } from "../expr";
import type { Level } from "../levels";

/** Every value a Bag constant can take. scripts/checks/tour.ts generates each pinned template with each one. */
export const BAG = {
  carry: [0.75, 1.25, 1.5, 2],
  slice: [-1.1, -0.7, -0.4, 0.4, 0.7, 1.1],
  loft: [0.5, 1, 1.5, 2],
} as const satisfies Record<string, readonly number[]>;

export type BagKey = keyof typeof BAG;
export const BAG_KEYS = Object.keys(BAG) as BagKey[];
export type Bag = Record<BagKey, number>;

/** Distinct colours for the bag labels (formula masks, Notebook, map icons). */
export const BAG_COLORS: Record<BagKey, string> = {
  carry: "#f59e0b",
  slice: "#38bdf8",
  loft: "#c084fc",
};

export const isBagKey = (k: unknown): k is BagKey => typeof k === "string" && Object.hasOwn(BAG, k);

/** The stable formula label of a bag constant: ?carry, ?slice, ?loft. */
export const bagLabel = (key: BagKey) => `?${key}`;

/** The bag key a formula label stands for (`?carry` → carry), or null for a per-hole label. */
export function bagKeyOfLabel(label: string): BagKey | null {
  const k = label.startsWith("?") ? label.slice(1) : "";
  return isBagKey(k) ? k : null;
}

/** Roll a Bag: one draw per key, in BAG_KEYS order. */
export function rollBag(rng: () => number): Bag {
  const out = {} as Bag;
  for (const k of BAG_KEYS) out[k] = BAG[k][Math.floor(rng() * BAG[k].length)];
  return out;
}

/** The bag keys a level uses: localConst → bagKey (unknown keys are a template bug and throw). */
export function levelBag(level: Level): Record<string, BagKey> {
  const out: Record<string, BagKey> = {};
  for (const [local, key] of Object.entries(level.bag ?? {})) {
    if (!isBagKey(key)) throw new Error(`"${level.name}" pins unknown bag key "${key}"`);
    if (!(local in level.fixed)) throw new Error(`"${level.name}" pins "${local}", which is not a fixed constant`);
    out[local] = key;
  }
  return out;
}

/** generateFlightHole opts for a level under this bag: pinned values and stable labels. */
export function bagOpts(level: Level, bag: Bag): { pinned: Env; labels: Record<string, string> } {
  const pinned: Env = {};
  const labels: Record<string, string> = {};
  for (const [local, key] of Object.entries(levelBag(level))) {
    pinned[local] = bag[key];
    labels[local] = bagLabel(key);
  }
  return { pinned, labels };
}

/** Shape check for a stored bag: every key present with one of its allowed values. */
export function isBag(v: unknown): v is Bag {
  if (!v || typeof v !== "object") return false;
  const b = v as Record<string, unknown>;
  return BAG_KEYS.every((k) => typeof b[k] === "number" && (BAG[k] as readonly number[]).includes(b[k] as number));
}
