// Pure guess parsing and verdicts (no React), shared by the UI (app/ui/guess.tsx re-exports
// these) and by the Tour run reducer, which runs under `node --experimental-strip-types`.

/** A side of a guess: a decimal, optionally times π ("2π", "-1.5pi"), or a bare "π" / "-π". */
export function parseGuessTerm(t: string): number | null {
  const m = /^([+-]?)((?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)?(π)?$/i.exec(t);
  if (!m || (!m[2] && !m[3])) return null;
  const n = (m[2] ? Number(m[2]) : 1) * (m[3] ? Math.PI : 1) * (m[1] === "-" ? -1 : 1);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse a player's guess: decimals ("1.5", "-.4"), fractions ("3/4", "-1/2"),
 * and π forms ("π", "pi", "-π/2", "2π/3"). Anything else (including "") is null.
 */
export function parseGuess(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const s = raw.trim().replace(/−/g, "-").replace(/\s+/g, "").replace(/pi/gi, "π");
  if (!s) return null;
  const parts = s.split("/");
  if (parts.length > 2) return null;
  const p = parseGuessTerm(parts[0]);
  if (p === null) return null;
  if (parts.length === 1) return p;
  const q = parseGuessTerm(parts[1]);
  if (q === null || q === 0) return null;
  const v = p / q;
  return Number.isFinite(v) ? v : null;
}

/** How close a guess came to the revealed value. */
export function guessVerdict(guess: number, value: number): "exact" | "close" | "miss" {
  const d = Math.abs(guess - value);
  return d < 1e-6 ? "exact" : d < 0.5 ? "close" : "miss";
}
