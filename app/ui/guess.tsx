"use client";

import { createContext, useContext } from "react";
import { type Expr } from "../expr";
import { guessVerdict, parseGuess, parseGuessTerm } from "../engine/guess";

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
  /** Labels whose guess is settled (the Tour's confirmed Notebook values): pencilled in, not editable. */
  locked?: Record<string, boolean>;
  /** Chip colour per label (the Tour's Bag labels). */
  colors?: Record<string, string>;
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
  const { guesses, setGuess, locked, colors } = useContext(GuessContext);
  if (locked?.[label] && guesses[label]) {
    return (
      <span
        className="block font-mono text-[11px] italic"
        style={{ color: colors?.[label] ?? "#fcd34d" }}
        title={`${label}: confirmed in your Notebook`}
      >
        ✎ {guesses[label]}
      </span>
    );
  }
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

export { parseGuess, parseGuessTerm, guessVerdict };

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
