import { type Level, type Settings } from "../levels";

/** Decimals for contact clues ((x, y) and t): enough to solve for a route-only constant. */
export const CONTACT_DIGITS = 3;

export function fmt(n: number, digits = 2) {
  if (!Number.isFinite(n)) return "undefined";
  return (Math.round(n * 10 ** digits) / 10 ** digits).toFixed(digits).replace(/\.?0+$/, "") || "0";
}

export function scoreName(strokes: number, par: number) {
  if (strokes === 1) return "Hole in one!";
  const d = strokes - par;
  if (d <= -3) return "Albatross!";
  if (d === -2) return "Eagle!";
  if (d === -1) return "Birdie!";
  if (d === 0) return "Par";
  if (d === 1) return "Bogey";
  if (d === 2) return "Double bogey";
  return `+${d}`;
}

export function relPar(d: number) {
  return d === 0 ? "E" : d > 0 ? `+${fmt(d, 1)}` : fmt(d, 1);
}

export function describeSettings(level: Level, s: Settings) {
  return level.free
    .map((c) => (c.kind === "fn" ? `${c.name}=${s.fns[c.name]}` : `${c.name}=${fmt(s.values[c.name])}`))
    .join(" ");
}
