// Links in the URL fragment: hash routes, seeded pin links and challenge links.
//
// - Routes: #/tour, #/tour/daily, #/tour/<seed>, #/classic, #/flight (empty: the default).
// - #p=<ref>.<code>: one exact pin. ref is c<i> (classic LEVELS[i]) or f<i> (FLIGHT_LEVELS[i]),
//   code the base32 seed the hole was generated from (generateHole / generateFlightHole with
//   pinRng(seed), a salted stream, so no pin code can rebuild a Daily hole). A tour is a whole run, so its ref carries the tour seed and has no
//   code: #p=t<tourSeed>.
// - #x=<payload>: a challenge. The payload is base64url of [version byte, ...UTF-8 compact
//   JSON] (no compression, so no CompressionStream). It holds the ref, the pin code and up to
//   six rows of {name, strokes per hole, dot codes per hole}. Swing settings are never put
//   in a link: they would give away the hidden constants.
//
// Decoding never trusts the payload: every field and limit is checked, and the hole is then
// rebuilt through the normal checked generator (exactly one perfect setting). Names are
// plain strings, rendered only as React text.
//
// Plain TS only (runs under node --experimental-strip-types).

import { LEVELS, hashSeed, mulberry32 } from "./levels";
import { FLIGHT_LEVELS } from "./holes/flight";
import { MAX_SHOTS } from "./types";

/* ---------------- Seed codes ---------------- */

/** Same unambiguous 32-letter alphabet as tour codes (no l, o, 0, 1). */
export const CODE_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
/** Random pin seeds have 30 bits: exactly six base32 characters. */
export const PIN_SEED_BITS = 30;
export const PIN_CODE_LEN = 6;

/** A seed (0 ≤ n < 2^32) as base32, left-padded to PIN_CODE_LEN (2^30 and up take 7). */
export function seedCode(n: number): string {
  let v = Math.floor(n) >>> 0;
  let s = "";
  do {
    s = CODE_ALPHABET[v % 32] + s;
    v = Math.floor(v / 32);
  } while (v > 0);
  return s.padStart(PIN_CODE_LEN, CODE_ALPHABET[0]);
}

/** The seed of a 1–7 character code, or null (bad character, or ≥ 2^32). */
export function parseSeedCode(s: string): number | null {
  if (typeof s !== "string" || s.length < 1 || s.length > 7) return null;
  let v = 0;
  for (const ch of s) {
    const d = CODE_ALPHABET.indexOf(ch);
    if (d < 0) return null;
    v = v * 32 + d;
  }
  return v < 2 ** 32 ? v : null;
}

/**
 * The RNG a pin seed generates its hole from. Salted ('gd-pin|<seed>'): the classic Daily
 * feeds generateHole mulberry32(hashSeed('gd-v1|<date>|...')), so an unsalted pin code equal
 * to that hash would open a Daily hole in practice (explore on, constants revealed).
 */
export const pinRng = (seed: number): (() => number) => mulberry32(hashSeed(`gd-pin|${Math.floor(seed) >>> 0}`));

/** A fresh random pin seed (30 bits, so its code is six characters). */
export const randomPinSeed = (rand: () => number = Math.random): number => Math.floor(rand() * 2 ** PIN_SEED_BITS);

/* ---------------- Hole refs ---------------- */

/** Holes in a tour (app/run/tour TOUR_HOLES; not imported, to keep this module light). */
const TOUR_LEN = 9;

export type HoleRef = { kind: "classic"; idx: number } | { kind: "flight"; idx: number } | { kind: "tour"; seed: string };

/** Tour codes (randomTourSeed) or a Daily Tour date; same rule as app/run/tour isTourSeed. */
const TOUR_SEED_RE = /^(?:[a-km-np-z2-9]{4,12}|\d{4}-\d{2}-\d{2})$/;

export function refText(ref: HoleRef): string {
  return ref.kind === "tour" ? `t${ref.seed}` : `${ref.kind === "classic" ? "c" : "f"}${ref.idx}`;
}

export function parseRef(s: string): HoleRef | null {
  if (typeof s !== "string") return null;
  const m = /^([cf])(\d{1,2})$/.exec(s);
  if (m) {
    const idx = Number(m[2]);
    const n = m[1] === "c" ? LEVELS.length : FLIGHT_LEVELS.length;
    if (!(idx < n) || String(idx) !== m[2]) return null;
    return { kind: m[1] === "c" ? "classic" : "flight", idx };
  }
  if (s[0] === "t" && TOUR_SEED_RE.test(s.slice(1))) return { kind: "tour", seed: s.slice(1) };
  return null;
}

export const sameRef = (a: HoleRef, b: HoleRef) => refText(a) === refText(b);
/** How many holes a ref's rows score: 1 for a single pin, 9 for a tour. */
export const refHoles = (ref: HoleRef) => (ref.kind === "tour" ? TOUR_LEN : 1);

/* ---------------- Pin links ---------------- */

/** One exact pin: a classic or flight template with its seed, or a whole tour (seed null). */
export type PinLink = { ref: HoleRef; seed: number | null };

export function pinText(p: PinLink): string {
  return p.ref.kind === "tour" ? refText(p.ref) : `${refText(p.ref)}.${seedCode(p.seed ?? 0)}`;
}

export function parsePin(s: string): PinLink | null {
  const dot = s.indexOf(".");
  const ref = parseRef(dot < 0 ? s : s.slice(0, dot));
  if (!ref) return null;
  if (ref.kind === "tour") return dot < 0 ? { ref, seed: null } : null;
  if (dot < 0) return null;
  const seed = parseSeedCode(s.slice(dot + 1));
  return seed === null ? null : { ref, seed };
}

/* ---------------- Challenges ---------------- */

export const CHALLENGE_VERSION = 1;
export const MAX_ROWS = 6;
export const MAX_NAME = 16;
/** Per-hole strokes: sunk scores include water penalties, a pick-up scores PICKED_UP. */
export const MAX_HOLE_STROKES = 2 * MAX_SHOTS;
/** Hard cap on the encoded payload (a URL fragment of a few hundred chars in practice). */
export const MAX_PAYLOAD = 2400;

/**
 * Dot codes, one per swing, in share-grid order:
 * 0 ⛳ in, 1 🟢 < 1 away, 2 🟡 < 3, 3 🟠 < 6, 4 🔴 further, 5 ⚫ out / lost, 6 🌳 blocked, 7 💧 water.
 */
export const DOT_EMOJI = ["⛳", "🟢", "🟡", "🟠", "🔴", "⚫", "🌳", "💧"] as const;
export const dotCodeOf = (emoji: string): string => String(Math.max(0, DOT_EMOJI.indexOf(emoji as (typeof DOT_EMOJI)[number])));
export const dotsEmoji = (codes: string): string => Array.from(codes, (c) => DOT_EMOJI[Number(c)] ?? "").join("");

export type ChallengeRow = { name: string; strokes: number[]; dots: string[] };
export type Challenge = { ref: HoleRef; seed: number | null; rows: ChallengeRow[] };

export const rowTotal = (r: ChallengeRow) => r.strokes.reduce((a, v) => a + v, 0);
/** The best (lowest) total among the rows: the number to beat. */
export const numberToBeat = (c: Challenge) => Math.min(...c.rows.map(rowTotal));

/**
 * Control, zero-width space, bidi-mark and bidi-override characters: never kept in a name.
 * U+200C / U+200D (ZWNJ / ZWJ) are kept: emoji ZWJ sequences and some scripts need them.
 */
const UNSAFE_CHARS = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u200b\\u200e\\u200f\\u2028-\\u202e\\u2066-\\u2069]", "g");

/** A display name cut to MAX_NAME characters, without control characters; "Golfer" if empty. */
export function cleanName(raw: string): string {
  const s = Array.from(String(raw ?? "").replace(UNSAFE_CHARS, "").trim())
    .slice(0, MAX_NAME)
    .join("")
    .trim();
  return s || "Golfer";
}

/** Append a row (the oldest rows drop off past MAX_ROWS). */
export function appendRow(c: Challenge, row: ChallengeRow): Challenge {
  return { ...c, rows: [...c.rows, { ...row, name: cleanName(row.name) }].slice(-MAX_ROWS) };
}

function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
}

export function encodeChallenge(c: Challenge): string {
  const body = {
    r: refText(c.ref),
    ...(c.ref.kind === "tour" ? {} : { s: seedCode(c.seed ?? 0) }),
    w: c.rows.slice(-MAX_ROWS).map((r) => [cleanName(r.name), r.strokes, r.dots]),
  };
  const json = new TextEncoder().encode(JSON.stringify(body));
  const bytes = new Uint8Array(json.length + 1);
  bytes[0] = CHALLENGE_VERSION;
  bytes.set(json, 1);
  return b64urlEncode(bytes);
}

export type Decoded<T> = { ok: true; value: T } | { ok: false; error: string };

export const LINK_ERRORS = {
  truncated: "This link looks cut off or damaged. Ask for it again, or copy the whole link.",
  version: "This link was made by a newer version of Golf DesCartes. Reload the page and try again.",
  invalid: "This link doesn't describe a hole we can build. Ask for it again.",
} as const;

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

function validRow(raw: unknown, holes: number): ChallengeRow | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  const [name, strokes, dots] = raw as unknown[];
  if (typeof name !== "string" || name.length > 4 * MAX_NAME || cleanName(name) !== name) return null;
  if (!Array.isArray(strokes) || strokes.length !== holes) return null;
  if (!strokes.every((v) => Number.isInteger(v) && v >= 1 && v <= MAX_HOLE_STROKES)) return null;
  if (!Array.isArray(dots) || dots.length !== holes) return null;
  if (!dots.every((d) => typeof d === "string" && new RegExp(`^[0-7]{0,${MAX_SHOTS}}$`).test(d))) return null;
  return { name, strokes: strokes as number[], dots: dots as string[] };
}

export function decodeChallenge(payload: string): Decoded<Challenge> {
  if (typeof payload !== "string" || payload.length === 0 || payload.length > MAX_PAYLOAD) return fail(LINK_ERRORS.truncated);
  const bytes = b64urlDecode(payload);
  if (!bytes || bytes.length < 2) return fail(LINK_ERRORS.truncated);
  if (bytes[0] !== CHALLENGE_VERSION) return fail(bytes[0] > CHALLENGE_VERSION ? LINK_ERRORS.version : LINK_ERRORS.invalid);
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(1)));
  } catch {
    return fail(LINK_ERRORS.truncated);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail(LINK_ERRORS.invalid);
  const b = body as Record<string, unknown>;
  const allowed = new Set(["r", "s", "w"]);
  if (Object.keys(b).some((k) => !allowed.has(k))) return fail(LINK_ERRORS.invalid);
  const ref = typeof b.r === "string" ? parseRef(b.r) : null;
  if (!ref) return fail(LINK_ERRORS.invalid);
  let seed: number | null = null;
  if (ref.kind === "tour") {
    if ("s" in b) return fail(LINK_ERRORS.invalid);
  } else {
    seed = typeof b.s === "string" ? parseSeedCode(b.s) : null;
    if (seed === null) return fail(LINK_ERRORS.invalid);
  }
  if (!Array.isArray(b.w) || b.w.length < 1 || b.w.length > MAX_ROWS) return fail(LINK_ERRORS.invalid);
  const rows: ChallengeRow[] = [];
  for (const r of b.w) {
    const row = validRow(r, refHoles(ref));
    if (!row) return fail(LINK_ERRORS.invalid);
    rows.push(row);
  }
  return { ok: true, value: { ref, seed, rows } };
}

/* ---------------- Hash routes ---------------- */

export type Screen = "tour" | "daily-tour" | "classic" | "flight";
export const SCREENS: readonly Screen[] = ["tour", "daily-tour", "classic", "flight"];
export const DEFAULT_SCREEN: Screen = "tour";

export type Route = {
  screen: Screen;
  /** #/tour/<seed>, #p=t<seed> or a tour challenge. */
  tourSeed?: string;
  /** #p= for a classic / flight pin, or the pin of a challenge. */
  pin?: PinLink;
  challenge?: Challenge;
  /** A link we could not read (the screen falls back to the default). */
  error?: string;
};

const screenOfRef = (ref: HoleRef): Screen => (ref.kind === "tour" ? "tour" : ref.kind);

/** Parse location.hash (with or without the leading '#'). Never throws. */
export function parseHash(hash: string): Route {
  const h = String(hash ?? "").replace(/^#/, "");
  if (h === "" || h === "/") return { screen: DEFAULT_SCREEN };
  if (h.startsWith("p=")) {
    let raw = h.slice(2);
    try {
      raw = decodeURIComponent(raw);
    } catch {
      return { screen: DEFAULT_SCREEN, error: LINK_ERRORS.truncated };
    }
    const pin = parsePin(raw.trim());
    if (!pin) return { screen: DEFAULT_SCREEN, error: LINK_ERRORS.truncated };
    if (pin.ref.kind === "tour") return { screen: "tour", tourSeed: pin.ref.seed };
    return { screen: screenOfRef(pin.ref), pin };
  }
  if (h.startsWith("x=")) {
    const d = decodeChallenge(h.slice(2).trim());
    if (!d.ok) return { screen: DEFAULT_SCREEN, error: d.error };
    const c = d.value;
    if (c.ref.kind === "tour") return { screen: "tour", tourSeed: c.ref.seed, challenge: c };
    return { screen: screenOfRef(c.ref), pin: { ref: c.ref, seed: c.seed }, challenge: c };
  }
  const parts = h.replace(/^\//, "").split("/");
  if (parts[0] === "tour") {
    if (parts.length === 1 || parts[1] === "") return { screen: "tour" };
    if (parts[1] === "daily" && parts.length === 2) return { screen: "daily-tour" };
    if (parts.length === 2 && TOUR_SEED_RE.test(parts[1])) return { screen: "tour", tourSeed: parts[1] };
    return { screen: "tour", error: LINK_ERRORS.truncated };
  }
  if ((parts[0] === "classic" || parts[0] === "flight") && parts.length === 1) return { screen: parts[0] };
  return { screen: DEFAULT_SCREEN };
}

/** The plain route hash for a screen (and a tour seed). */
export function screenHash(screen: Screen, tourSeed?: string): string {
  if (screen === "daily-tour") return "#/tour/daily";
  if (screen === "tour") return tourSeed ? `#/tour/${tourSeed}` : "#/tour";
  return `#/${screen}`;
}
export const pinHash = (p: PinLink) => `#p=${pinText(p)}`;
export const challengeHash = (c: Challenge) => `#x=${encodeChallenge(c)}`;
