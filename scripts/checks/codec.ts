// Pin-link and challenge-link checks (loaded by scripts/verify.ts):
// - links/classic-pin: a random 30-bit practice pin seed (what the game rolls), written as a
//   #p link and read back, rebuilds the same hole as direct generation, and that hole has
//   exactly one perfect setting (full-grid verifyUnique).
// - links/flight-pin: the same for a Flight Range template (rotating per seed), checked with
//   the flight collision sweep and solution sinking.
// - links/challenge: a random challenge round-trips through #x, and every truncation of it
//   is rejected (never mis-read as another valid challenge).
//
// Only types are imported from ../verify (a runtime import would deadlock; see verify.ts).

import type { Check } from "../verify";
import { LEVELS, generateHole, mulberry32 } from "../../app/levels";
import { FLIGHT_LEVELS } from "../../app/holes/flight";
import { generateFlightHole, FlightGenerationError } from "../../app/engine/generate";
import { samplePath } from "../../app/engine/flight";
import { resolveFlight } from "../../app/engine/hazards";
import { verifyUnique } from "../../app/engine/solve";
import { compileFormulas } from "../../app/expr";
import { MAX_SHOTS } from "../../app/types";
import {
  MAX_ROWS, decodeChallenge, encodeChallenge, parseHash, pinHash, pinRng, randomPinSeed, type Challenge, type HoleRef,
} from "../../app/codec";
import { collisionSweep } from "./flight";

function linkedSeed(ref: HoleRef, seed: number): number | string {
  const r = parseHash(pinHash({ ref, seed }));
  if (!r.pin || r.error) return `link did not parse: ${r.error}`;
  if (JSON.stringify(r.pin.ref) !== JSON.stringify(ref)) return `ref changed: ${JSON.stringify(r.pin.ref)}`;
  if (r.pin.seed !== seed) return `seed changed: ${r.pin.seed} vs ${seed}`;
  return seed;
}

const classicPin: Check = {
  name: "links/classic-pin",
  run(seed) {
    const rng = mulberry32(seed ^ 0x9e3779b9);
    const idx = seed % LEVELS.length;
    const level = LEVELS[idx];
    const pin = randomPinSeed(rng);
    const back = linkedSeed({ kind: "classic", idx }, pin);
    if (typeof back === "string") return back;
    let a, b;
    try {
      a = generateHole(level, pinRng(pin));
      b = generateHole(level, pinRng(back));
    } catch (e) {
      return `generation failed: ${(e as Error).message}`;
    }
    if (JSON.stringify([a.fixed, a.target, a.solution]) !== JSON.stringify([b.fixed, b.target, b.solution])) return "link rebuilt a different hole";
    const run = compileFormulas(b.defs, b.x, b.y);
    const r = verifyUnique((s) => run(s.values, s.fns), level.free, b.solution, b.target, level.radius);
    return r.ok ? null : `exact=${r.exact} rivals=${r.rivals.length}`;
  },
};

const flightPin: Check = {
  name: "links/flight-pin",
  run(seed) {
    const rng = mulberry32(seed ^ 0x51ed270b);
    const idx = seed % FLIGHT_LEVELS.length;
    const level = FLIGHT_LEVELS[idx];
    const pin = randomPinSeed(rng);
    const back = linkedSeed({ kind: "flight", idx }, pin);
    if (typeof back === "string") return back;
    let a, b;
    try {
      a = generateFlightHole(level, pinRng(pin));
      b = generateFlightHole(level, pinRng(back));
    } catch (e) {
      // The game skips a seed that can't build a hole, so it never shows a link to one.
      return e instanceof FlightGenerationError ? null : `generation failed: ${(e as Error).message}`;
    }
    if (JSON.stringify([a.fixed, a.target, a.solution, a.hazards]) !== JSON.stringify([b.fixed, b.target, b.solution, b.hazards])) {
      return "link rebuilt a different hole";
    }
    const r = resolveFlight(samplePath(b, b.solution, {}, { flight: true }), b.hazards, b.target, level.radius);
    if (r.status !== "in") return `solution resolves "${r.status}"`;
    return collisionSweep(level, b, false);
  },
};

const challenge: Check = {
  name: "links/challenge",
  run(seed) {
    const rng = mulberry32(seed ^ 0x2545f491);
    const pick = (n: number) => Math.floor(rng() * n);
    const tour = rng() < 0.3;
    const holes = tour ? 9 : 1;
    const ref: HoleRef = tour ? { kind: "tour", seed: "abcdef".slice(0, 4 + pick(3)) } : rng() < 0.5 ? { kind: "classic", idx: pick(LEVELS.length) } : { kind: "flight", idx: pick(FLIGHT_LEVELS.length) };
    const c: Challenge = {
      ref,
      seed: tour ? null : randomPinSeed(rng),
      rows: Array.from({ length: 1 + pick(MAX_ROWS) }, (_, i) => ({
        name: `P${i}${Array.from("é🏌x").slice(0, pick(4)).join("")}`,
        strokes: Array.from({ length: holes }, () => 1 + pick(20)),
        dots: Array.from({ length: holes }, () => Array.from({ length: pick(MAX_SHOTS + 1) }, () => String(pick(8))).join("")),
      })),
    };
    const enc = encodeChallenge(c);
    const d = decodeChallenge(enc);
    if (!d.ok) return `round trip failed: ${d.error}`;
    if (JSON.stringify(d.value) !== JSON.stringify(c)) return "round trip changed the challenge";
    for (let n = 0; n < enc.length; n++) if (decodeChallenge(enc.slice(0, n)).ok) return `truncation to ${n} chars decoded`;
    return null;
  },
};

export const checks: Check[] = [classicPin, flightPin, challenge];
