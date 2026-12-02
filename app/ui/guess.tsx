"use client";

import { createContext, useContext } from "react";
import { type Expr } from "../expr";

/* ---------------- Formula rendering ---------------- */

/** Guesses for hidden constants, keyed by label: they drive the theory ghost and the reveal check. */
export const GuessContext = createContext<{
  guesses: Record<string, string>;
  setGuess: (label: string, v: string) => void;
  /**
   * True hidden values by label, filled in only once the hole is over. The revealed
   * formula node can't be used: substitute() tidies `+ -3` into `- 3`, flipping its sign.
   */
  truth: Record<string, number>;
}>({
  guesses: {},
  setGuess: () => {},
  truth: {},
});

/** Hangs its content just below the wrapped element without affecting the formula's layout. */
export function Below({ children, below }: { children: React.ReactNode; below: React.ReactNode }) {
  return (
    <span className="relative inline-block">
      {children}
      {below && (
        <span className="absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap text-base not-italic">{below}</span>
      )}
    </span>
  );
}

export function GuessBox({ label }: { label: string }) {
  const { guesses, setGuess } = useContext(GuessContext);
  return (
    <input
      type="text"
      autoComplete="off"
      spellCheck={false}
      value={guesses[label] ?? ""}
      onChange={(ev) => setGuess(label, ev.target.value)}
      placeholder="guess"
      aria-label={`Your guess for ${label}`}
      className="block w-12 rounded border border-white/10 bg-black/40 px-1 py-0.5 text-center font-mono text-[11px] text-white placeholder:text-white/20"
    />
  );
}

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
  const s = raw.trim().replace(/\u2212/g, "-").replace(/\s+/g, "").replace(/pi/gi, "π");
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

/**
 * The formula with every hidden constant replaced by the player's guess, or null if
 * any guess is missing or unreadable. Masked nodes still carry the true value, so it
 * must never be used here: a missing guess means no ghost, never a fallback.
 */
export function withGuesses(e: Expr, guesses: Record<string, string>): Expr | null {
  switch (e.kind) {
    case "num": {
      if (!e.mask) return e;
      const g = parseGuess(guesses[e.mask]);
      return g === null ? null : { kind: "num", value: g };
    }
    case "var":
      return e;
    case "neg":
    case "fn":
    case "call": {
      const arg = withGuesses(e.arg, guesses);
      return arg && { ...e, arg };
    }
    case "bin": {
      const left = withGuesses(e.left, guesses);
      const right = withGuesses(e.right, guesses);
      return left && right && { ...e, left, right };
    }
  }
}

/** How close a guess came to the revealed value. */
export function guessVerdict(guess: number, value: number): "exact" | "close" | "miss" {
  const d = Math.abs(guess - value);
  return d < 1e-6 ? "exact" : d < 0.5 ? "close" : "miss";
}

export function GuessNote({ label }: { label: string }) {
  const { guesses, truth } = useContext(GuessContext);
  const raw = guesses[label]?.trim();
  if (!raw) return null;
  const g = parseGuess(raw);
  const value = truth[label];
  if (g === null || value === undefined) return <span className="font-mono text-[11px] text-white/40">guess {raw}</span>;
  const v = guessVerdict(g, value);
  return v === "exact" ? (
    <span className="font-mono text-[11px] text-emerald-300">✓ called it</span>
  ) : v === "close" ? (
    <span className="font-mono text-[11px] text-amber-300">≈ guess {raw}</span>
  ) : (
    <span className="font-mono text-[11px] text-rose-300">✗ guess {raw}</span>
  );
}
