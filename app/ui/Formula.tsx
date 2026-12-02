"use client";

import { createContext, useContext } from "react";
import { CONSTANTS, precedence, type Expr } from "../expr";
import { Below, GuessBox, GuessContext, GuessNote } from "./guess";

/** A hidden (or just revealed) constant, as a number node with `mask` or `reveal` set. */
export function marked(e: Expr): { label: string; hidden: boolean } | null {
  if (e.kind !== "num") return null;
  if (e.mask) return { label: e.mask, hidden: true };
  if (e.reveal) return { label: e.reveal, hidden: false };
  return null;
}

/**
 * For each label, the one marked node that carries its guess box (or revealed note): the
 * first in reading order. A constant that appears several times (Slice's turn rate, in
 * four places) then gets one box, not four. Without a provider every marked node has one.
 */
export const MarkOwners = createContext<Map<string, Expr> | null>(null);

/** The first marked node per label across these formulas, in order (see MarkOwners). */
export function firstMarks(exprs: readonly Expr[]): Map<string, Expr> {
  const out = new Map<string, Expr>();
  const walk = (e: Expr) => {
    switch (e.kind) {
      case "num": {
        const m = marked(e);
        if (m && !out.has(m.label)) out.set(m.label, e);
        return;
      }
      case "var":
        return;
      case "neg":
      case "fn":
      case "call":
        return walk(e.arg);
      case "bin":
        walk(e.left);
        walk(e.right);
    }
  };
  exprs.forEach(walk);
  return out;
}

/** The guess box (while hidden) or the player's guess (once revealed) for a marked constant. */
export function underMarked(m: { label: string; hidden: boolean }) {
  return m.hidden ? <GuessBox label={m.label} /> : <GuessNote label={m.label} />;
}

export function hasMarked(e: Expr): boolean {
  switch (e.kind) {
    case "num":
      return !!marked(e);
    case "var":
      return false;
    case "neg":
    case "fn":
    case "call":
      return hasMarked(e.arg);
    case "bin":
      return hasMarked(e.left) || hasMarked(e.right);
  }
}

/**
 * `bare`: render a marked constant without its guess box, because an enclosing
 * element (e.g. a whole power a^?) carries it instead.
 */
export function Formula({ e, bare = false }: { e: Expr; bare?: boolean }) {
  const owners = useContext(MarkOwners);
  const { colors } = useContext(GuessContext);
  /** Whether this marked node carries its label's box (see MarkOwners). */
  const owns = (node: Expr, label: string) => !owners || !owners.has(label) || owners.get(label) === node;
  const child = (c: Expr, paren: boolean, childBare = false) => {
    const inner = <Formula e={c} bare={childBare} />;
    return paren ? <>({inner})</> : inner;
  };

  let body: React.ReactNode;
  switch (e.kind) {
    case "num": {
      const m = marked(e);
      if (!m) {
        body = <span className="text-amber-300/90">{e.value < 0 ? `(−${-e.value})` : e.value}</span>;
        break;
      }
      const tint = colors?.[m.label];
      const chip = m.hidden && tint ? (
        <span
          className="rounded px-1 font-semibold not-italic"
          style={{ color: tint, backgroundColor: `${tint}26` }}
          title="A Bag constant: the same all tour, revealed when the tour is over"
        >
          {m.label}
        </span>
      ) : m.hidden ? (
        <span className="rounded bg-amber-300/15 px-1 font-semibold not-italic text-amber-300" title="Hidden constant, revealed when the hole is over">
          {m.label}
        </span>
      ) : (
        <span className="rounded bg-amber-300/15 px-1 font-semibold text-amber-200">{e.value < 0 ? `(−${-e.value})` : e.value}</span>
      );
      body = bare || !owns(e, m.label) ? chip : <Below below={underMarked(m)}>{chip}</Below>;
      break;
    }
    case "var":
      body =
        e.name in CONSTANTS ? (
          <span className="text-amber-300/90">{e.name}</span>
        ) : (
          <span className="italic text-sky-300">{e.name}</span>
        );
      break;
    case "neg":
      body = <>−{child(e.arg, precedence(e.arg) < 3)}</>;
      break;
    case "fn":
      body = (
        <>
          <span className="text-violet-300">{e.fn}</span>({child(e.arg, false)})
        </>
      );
      break;
    case "call":
      body = (
        <>
          <span className="italic text-rose-300">{e.name}</span>({child(e.arg, false)})
        </>
      );
      break;
    case "bin": {
      const p = precedence(e);
      const lp = precedence(e.left) < p || (e.op === "^" && precedence(e.left) <= p);
      const rp = e.op !== "^" && (precedence(e.right) < p || (e.op !== "+" && e.op !== "*" && precedence(e.right) === p));
      if (e.op === "^") {
        // A hidden exponent keeps its box under the whole power so the "?" still reads as a superscript.
        const m = marked(e.right);
        const power = (
          <>
            {child(e.left, lp)}
            <sup className="text-[0.7em]">{child(e.right, false, !!m)}</sup>
          </>
        );
        body = m && owns(e.right, m.label) ? <Below below={underMarked(m)}>{power}</Below> : power;
      } else {
        const sym = e.op === "*" ? "·" : e.op === "-" ? "−" : e.op;
        body = (
          <>
            {child(e.left, lp)}
            <span className="mx-1 text-white/50">{sym}</span>
            {child(e.right, rp)}
          </>
        );
      }
    }
  }

  return <span>{body}</span>;
}

export function FormulaLine({ label, e }: { label: string; e: Expr }) {
  return (
    <div className={`flex max-w-full flex-wrap items-baseline gap-x-2 font-mono text-base sm:text-lg ${hasMarked(e) ? "pb-7" : ""}`}>
      <span className="px-1 italic text-white">{label}</span>
      <span className="text-white/40">=</span>
      <span className="break-words">
        <Formula e={e} />
      </span>
    </div>
  );
}
