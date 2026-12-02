// Tiny expression tree used by Golf DesCartes: evaluation + structure for rendering.

export type Expr =
  /** `mask`: shown as this label instead of the value; `reveal`: the label of a formerly hidden constant, now shown. */
  | { kind: "num"; value: number; mask?: string; reveal?: string }
  | { kind: "var"; name: string }
  | { kind: "bin"; op: "+" | "-" | "*" | "/" | "^"; left: Expr; right: Expr }
  | { kind: "neg"; arg: Expr }
  | { kind: "fn"; fn: FnName; arg: Expr }
  /** A call to a function the player chooses (e.g. f), resolved at evaluation time. */
  | { kind: "call"; name: string; arg: Expr };

export type FnName = "sin" | "cos" | "exp" | "sqrt" | "abs";
export type FnEnv = Record<string, FnName>;

export const FUNCS: Record<FnName, (x: number) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  exp: Math.exp,
  sqrt: Math.sqrt,
  abs: Math.abs,
};

export const num = (value: number): Expr => ({ kind: "num", value });
export const v = (name: string): Expr => ({ kind: "var", name });
const lift = (e: Expr | number | string): Expr =>
  typeof e === "number" ? num(e) : typeof e === "string" ? v(e) : e;

type Arg = Expr | number | string;
export const add = (l: Arg, r: Arg): Expr => ({ kind: "bin", op: "+", left: lift(l), right: lift(r) });
export const sub = (l: Arg, r: Arg): Expr => ({ kind: "bin", op: "-", left: lift(l), right: lift(r) });
export const mul = (l: Arg, r: Arg): Expr => ({ kind: "bin", op: "*", left: lift(l), right: lift(r) });
export const div = (l: Arg, r: Arg): Expr => ({ kind: "bin", op: "/", left: lift(l), right: lift(r) });
export const pow = (l: Arg, r: Arg): Expr => ({ kind: "bin", op: "^", left: lift(l), right: lift(r) });
export const neg = (a: Arg): Expr => ({ kind: "neg", arg: lift(a) });
export const sin = (a: Arg): Expr => ({ kind: "fn", fn: "sin", arg: lift(a) });
export const cos = (a: Arg): Expr => ({ kind: "fn", fn: "cos", arg: lift(a) });
export const exp = (a: Arg): Expr => ({ kind: "fn", fn: "exp", arg: lift(a) });
export const sqrt = (a: Arg): Expr => ({ kind: "fn", fn: "sqrt", arg: lift(a) });
export const abs = (a: Arg): Expr => ({ kind: "fn", fn: "abs", arg: lift(a) });
export const call = (name: string, a: Arg): Expr => ({ kind: "call", name, arg: lift(a) });

export type Env = Record<string, number>;

/** Named constants (e.g. π) usable as variables in any formula; never hidden. */
export const CONSTANTS: Env = { "π": Math.PI };

export function evaluate(e: Expr, env: Env, fns: FnEnv = {}): number {
  switch (e.kind) {
    case "num":
      return e.value;
    case "var":
      return env[e.name] ?? CONSTANTS[e.name] ?? NaN;
    case "neg":
      return -evaluate(e.arg, env, fns);
    case "fn":
      return FUNCS[e.fn](evaluate(e.arg, env, fns));
    case "call": {
      const f = fns[e.name];
      return f ? FUNCS[f](evaluate(e.arg, env, fns)) : NaN;
    }
    case "bin": {
      const l = evaluate(e.left, env, fns);
      const r = evaluate(e.right, env, fns);
      switch (e.op) {
        case "+": return l + r;
        case "-": return l - r;
        case "*": return l * r;
        case "/": return l / r;
        case "^": return Math.pow(l, r);
      }
    }
  }
}

/** Evaluate intermediate definitions in order, returning the full environment. */
export function evaluateDefs(defs: { name: string; expr: Expr }[], env: Env, fns: FnEnv = {}): Env {
  const out = { ...env };
  for (const d of defs) out[d.name] = evaluate(d.expr, out, fns);
  return out;
}

const PREC: Record<string, number> = { "+": 1, "-": 1, "*": 2, "/": 2, "^": 3 };

export function precedence(e: Expr): number {
  if (e.kind === "bin") return PREC[e.op];
  if (e.kind === "neg") return 2.5;
  return 4;
}

/** Plain-text form, used as a stable key / label for a component. */
export function toText(e: Expr): string {
  switch (e.kind) {
    case "num":
      return e.mask ?? String(e.value);
    case "var":
      return e.name;
    case "neg":
      return "-" + wrap(e.arg, precedence(e.arg) < 3);
    case "fn":
      return `${e.fn}(${toText(e.arg)})`;
    case "call":
      return `${e.name}(${toText(e.arg)})`;
    case "bin": {
      const p = PREC[e.op];
      const l = wrap(e.left, precedence(e.left) < p || (e.op === "^" && precedence(e.left) <= p));
      const r = wrap(e.right, precedence(e.right) < p || (e.op !== "+" && e.op !== "*" && precedence(e.right) === p));
      const sym = e.op === "*" ? "·" : e.op;
      return e.op === "^" ? `${l}^${r}` : `${l} ${sym} ${r}`;
    }
  }
}

/** Names of all variables an expression references directly. */
export function varsOf(e: Expr, out: Set<string> = new Set()): Set<string> {
  switch (e.kind) {
    case "var":
      out.add(e.name);
      break;
    case "neg":
    case "fn":
    case "call":
      varsOf(e.arg, out);
      break;
    case "bin":
      varsOf(e.left, out);
      varsOf(e.right, out);
      break;
  }
  return out;
}

function wrap(e: Expr, paren: boolean): string {
  return paren ? `(${toText(e)})` : toText(e);
}

/** Compiled (closure-tree) evaluation; mirrors evaluate() exactly. */
export { compile, compileFormulas, equal } from "./engine/compile";
