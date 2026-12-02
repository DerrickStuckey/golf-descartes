// Link codec tests: seed codes, pin links, challenge payloads and hash routes.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CHALLENGE_VERSION, LINK_ERRORS, MAX_ROWS, appendRow, cleanName, decodeChallenge, encodeChallenge, numberToBeat,
  parseHash, parsePin, parseRef, parseSeedCode, pinHash, pinRng, pinText, randomPinSeed, screenHash, seedCode, challengeHash,
  type Challenge,
} from "../app/codec";
import { DAILY_SALT, LEVELS, dailyHole, generateHole, hashSeed, mulberry32 } from "../app/levels";
import { FLIGHT_LEVELS } from "../app/holes/flight";
import { generateFlightHole } from "../app/engine/generate";

const b64 = (bytes: number[]) => Buffer.from(bytes).toString("base64url");
const raw = (version: number, body: unknown) => b64([version, ...Buffer.from(JSON.stringify(body))]);

test("seed codes round-trip and random pin seeds are six characters", () => {
  const rng = mulberry32(7);
  for (let i = 0; i < 2000; i++) {
    const n = randomPinSeed(rng);
    const c = seedCode(n);
    assert.equal(c.length, 6);
    assert.equal(parseSeedCode(c), n);
  }
  assert.equal(parseSeedCode(seedCode(2 ** 32 - 1)), 2 ** 32 - 1);
  for (const bad of ["", "abcdefgh", "ab0c", "ABC", "a l", "zzzzzzz"]) assert.equal(parseSeedCode(bad), null, bad);
});

test("refs and pin links validate", () => {
  assert.deepEqual(parseRef("c3"), { kind: "classic", idx: 3 });
  assert.deepEqual(parseRef("f0"), { kind: "flight", idx: 0 });
  assert.deepEqual(parseRef("tabcdef"), { kind: "tour", seed: "abcdef" });
  assert.deepEqual(parseRef("t2026-12-02"), { kind: "tour", seed: "2026-12-02" });
  for (const bad of [`c${LEVELS.length}`, `f${FLIGHT_LEVELS.length}`, "c03", "c-1", "x1", "t", "tAB", "t<b>"]) assert.equal(parseRef(bad), null, bad);
  const p = { ref: { kind: "classic" as const, idx: 3 }, seed: 123456 };
  assert.deepEqual(parsePin(pinText(p)), p);
  assert.equal(parsePin("c3"), null);
  assert.equal(parsePin("tabcdef.x"), null);
  assert.deepEqual(parsePin("tabcdef"), { ref: { kind: "tour", seed: "abcdef" }, seed: null });
});

test("a pin link rebuilds the exact same hole", () => {
  for (const [i, level] of LEVELS.entries()) {
    const seed = randomPinSeed(mulberry32(i));
    const pin = parseHash(pinHash({ ref: { kind: "classic", idx: i }, seed })).pin!;
    const a = generateHole(level, pinRng(seed));
    const b = generateHole(LEVELS[pin.ref.kind === "classic" ? pin.ref.idx : -1], pinRng(pin.seed!));
    assert.deepEqual(b.target, a.target);
    assert.deepEqual(b.fixed, a.fixed);
  }
  const seed = 99;
  const pin = parseHash(pinHash({ ref: { kind: "flight", idx: 1 }, seed })).pin!;
  assert.equal(pin.seed, seed);
  const a = generateFlightHole(FLIGHT_LEVELS[1], pinRng(seed));
  const b = generateFlightHole(FLIGHT_LEVELS[1], pinRng(pin.seed!));
  assert.deepEqual(b.target, a.target);
  assert.deepEqual(b.hazards, a.hazards);
});

test("a pin code can't open a classic Daily hole", () => {
  const date = "2026-12-03";
  for (let i = 0; i < LEVELS.length; i++) {
    const daily = dailyHole(date, i);
    const seed = hashSeed(`gd-${DAILY_SALT}|${date}|${i}|0`);
    const pin = parseHash(pinHash({ ref: { kind: "classic", idx: i }, seed })).pin!;
    let h;
    try {
      h = generateHole(LEVELS[i], pinRng(pin.seed!));
    } catch {
      continue;
    }
    assert.notDeepEqual(h.target, daily.target);
  }
});

const sample: Challenge = {
  ref: { kind: "classic", idx: 2 },
  seed: 4242,
  rows: [{ name: "Ann", strokes: [3], dots: ["320"] }],
};

test("challenges round-trip, append rows and cap at six", () => {
  const d = decodeChallenge(encodeChallenge(sample));
  assert.ok(d.ok);
  assert.deepEqual(d.value, sample);
  assert.equal(numberToBeat(sample), 3);
  let c = sample;
  for (let i = 0; i < 8; i++) c = appendRow(c, { name: `P${i}`, strokes: [i + 1], dots: ["1".repeat(i) + "0"] });
  assert.equal(c.rows.length, MAX_ROWS);
  assert.equal(c.rows[c.rows.length - 1].name, "P7");
  const back = decodeChallenge(encodeChallenge(c));
  assert.ok(back.ok);
  assert.deepEqual(back.value, c);
  const tour: Challenge = { ref: { kind: "tour", seed: "abcdef" }, seed: null, rows: [{ name: "Zoë 🏌", strokes: [3, 4, 5, 3, 4, 5, 3, 4, 12], dots: ["10", "210", "3210", "0", "10", "110", "0", "10", ""] }] };
  const t = decodeChallenge(encodeChallenge(tour));
  assert.ok(t.ok);
  assert.deepEqual(t.value, tour);
  const r = parseHash(challengeHash(tour));
  assert.equal(r.screen, "tour");
  assert.equal(r.tourSeed, "abcdef");
});

test("names are cleaned and bounded", () => {
  assert.equal(cleanName("  <b>Robert'); DROP</b>  "), "<b>Robert'); DRO");
  assert.equal(cleanName("a‮b\u0000c"), "abc");
  assert.equal(cleanName(""), "Golfer");
  // Emoji ZWJ sequences survive; zero-width spaces and bidi marks don't.
  assert.equal(cleanName("Ann\u{1F469}\u200D\u{1F4BB}"), "Ann\u{1F469}\u200D\u{1F4BB}");
  assert.equal(cleanName("a\u200Bb\u200Fc"), "abc");
  assert.equal(cleanName("x".repeat(40)).length, 16);
});

test("bad payloads are rejected with friendly errors", () => {
  const good = encodeChallenge(sample);
  for (let n = 1; n < good.length; n += 3) {
    const d = decodeChallenge(good.slice(0, n));
    assert.equal(d.ok, false, `truncated at ${n}`);
  }
  const bad: unknown[] = [
    { r: "c2", s: "aaaaey", w: [] },
    { r: "c2", s: "aaaaey", w: [["A", [3], ["12"]], ["B", [3], ["1"]], ["C", [3], ["1"]], ["D", [3], ["1"]], ["E", [3], ["1"]], ["F", [3], ["1"]], ["G", [3], ["1"]]] },
    { r: "c99", s: "aaaaey", w: [["A", [3], ["12"]]] },
    { r: "c2", w: [["A", [3], ["12"]]] },
    { r: "c2", s: "aaaaey", w: [["A", [3, 4], ["12", "1"]]] },
    { r: "c2", s: "aaaaey", w: [["A", [0], ["12"]]] },
    { r: "c2", s: "aaaaey", w: [["A", [2.5], ["12"]]] },
    { r: "c2", s: "aaaaey", w: [["A", [3], ["19"]]] },
    { r: "c2", s: "aaaaey", w: [["A", [3], ["01234567012"]]] },
    { r: "c2", s: "aaaaey", w: [["x".repeat(17), [3], ["1"]]] },
    { r: "c2", s: "aaaaey", w: [["", [3], ["1"]]] },
    { r: "c2", s: "aaaaey", w: [["A\u0007", [3], ["1"]]] },
    { r: "c2", s: "aaaaey", w: [["A", [3], ["1"], "settings"]] },
    { r: "c2", s: "aaaaey", w: [["A", [3], ["1"]]], v: { a: 1 } },
    { r: "tabcdef", s: "aaaaey", w: [["A", [3], ["1"]]] },
    { r: "tabcdef", w: [["A", [3], ["1"]]] },
    [1, 2, 3],
    null,
  ];
  for (const body of bad) assert.equal(decodeChallenge(raw(CHALLENGE_VERSION, body)).ok, false, JSON.stringify(body));
  const newer = decodeChallenge(raw(CHALLENGE_VERSION + 1, { r: "c2" }));
  assert.deepEqual(newer, { ok: false, error: LINK_ERRORS.version });
  assert.equal(decodeChallenge("!!!").ok, false);
  assert.equal(decodeChallenge("x".repeat(5000)).ok, false);
  assert.equal(decodeChallenge(b64([CHALLENGE_VERSION, 0xff, 0xfe])).ok, false);
});

test("hash routes", () => {
  assert.deepEqual(parseHash(""), { screen: "tour" });
  assert.deepEqual(parseHash("#/tour"), { screen: "tour" });
  assert.deepEqual(parseHash("#/tour/daily"), { screen: "daily-tour" });
  assert.deepEqual(parseHash("#/tour/abcdef"), { screen: "tour", tourSeed: "abcdef" });
  assert.deepEqual(parseHash("#/classic"), { screen: "classic" });
  assert.deepEqual(parseHash("#/flight"), { screen: "flight" });
  assert.deepEqual(parseHash("#p=tabcdef"), { screen: "tour", tourSeed: "abcdef" });
  assert.equal(parseHash("#p=f1.aaaaey").screen, "flight");
  assert.equal(parseHash("#p=c1").error, LINK_ERRORS.truncated);
  assert.equal(parseHash("#p=%E0%A4%A").error, LINK_ERRORS.truncated);
  assert.equal(parseHash("#x=" + encodeChallenge(sample).slice(0, 10)).screen, "tour");
  assert.ok(parseHash("#x=" + encodeChallenge(sample).slice(0, 10)).error);
  const r = parseHash(challengeHash(sample));
  assert.equal(r.screen, "classic");
  assert.deepEqual(r.pin, { ref: sample.ref, seed: sample.seed });
  for (const s of ["tour", "daily-tour", "classic", "flight"] as const) assert.equal(parseHash(screenHash(s)).screen, s);
  assert.equal(parseHash("#/nowhere").screen, "tour");
});
