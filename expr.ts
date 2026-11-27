// Tiny expression tree used by Function Golf: evaluation + structure for rendering.

export type Expr =
  | { kind: "num"; value: number }
  | { kind: "var"; name: string }
  | { kind: "bin"; op: "+" | "-" | "*" | "/" | "^"; left: Expr; right: Expr }
  | { kind: "neg"; arg: Expr }
  | { kind: "fn"; fn: "sin" | "cos" | "exp" | "sqrt" | "abs"; arg: Expr };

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

export type Env = Record<string, number>;

export function evaluate(e: Expr, env: Env): number {
  switch (e.kind) {
    case "num":
      return e.value;
    case "var":
      return env[e.name] ?? NaN;
    case "neg":
      return -evaluate(e.arg, env);
    case "fn": {
      const a = evaluate(e.arg, env);
      return e.fn === "sin" ? Math.sin(a)
        : e.fn === "cos" ? Math.cos(a)
        : e.fn === "exp" ? Math.exp(a)
        : e.fn === "sqrt" ? Math.sqrt(a)
        : Math.abs(a);
    }
    case "bin": {
      const l = evaluate(e.left, env);
      const r = evaluate(e.right, env);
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
export function evaluateDefs(defs: { name: string; expr: Expr }[], env: Env): Env {
  const out = { ...env };
  for (const d of defs) out[d.name] = evaluate(d.expr, out);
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
      return String(e.value);
    case "var":
      return e.name;
    case "neg":
      return "-" + wrap(e.arg, precedence(e.arg) < 3);
    case "fn":
      return `${e.fn}(${toText(e.arg)})`;
    case "bin": {
      const p = PREC[e.op];
      const l = wrap(e.left, precedence(e.left) < p || (e.op === "^" && precedence(e.left) <= p));
      const r = wrap(e.right, precedence(e.right) < p || (e.op !== "+" && e.op !== "*" && precedence(e.right) === p));
      const sym = e.op === "*" ? "·" : e.op;
      return e.op === "^" ? `${l}^${r}` : `${l} ${sym} ${r}`;
    }
  }
}

function wrap(e: Expr, paren: boolean): string {
  return paren ? `(${toText(e)})` : toText(e);
}
