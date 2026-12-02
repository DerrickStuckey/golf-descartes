// Compiled evaluation: turns an Expr into a closure tree once, so hot loops (uniqueness
// sweeps, flight sampling) skip the per-node switch. Mirrors evaluate() in ../expr exactly,
// including CONSTANTS lookups, call semantics and NaN propagation. No eval / new Function.
//
// Module top level must not touch runtime values from ../expr (expr re-exports this file,
// so they may not be initialised yet); they are only read inside the returned closures.

import { CONSTANTS, FUNCS, type Env, type Expr, type FnEnv } from "../expr";

export type Compiled = (env: Env, fns: FnEnv) => number;

export function compile(e: Expr): Compiled {
  switch (e.kind) {
    case "num": {
      const value = e.value;
      return () => value;
    }
    case "var": {
      const name = e.name;
      return (env) => env[name] ?? CONSTANTS[name] ?? NaN;
    }
    case "neg": {
      const a = compile(e.arg);
      return (env, fns) => -a(env, fns);
    }
    case "fn": {
      const a = compile(e.arg);
      const name = e.fn;
      return (env, fns) => FUNCS[name](a(env, fns));
    }
    case "call": {
      const a = compile(e.arg);
      const name = e.name;
      return (env, fns) => {
        const f = fns[name];
        return f ? FUNCS[f](a(env, fns)) : NaN;
      };
    }
    case "bin": {
      const l = compile(e.left);
      const r = compile(e.right);
      switch (e.op) {
        case "+": return (env, fns) => l(env, fns) + r(env, fns);
        case "-": return (env, fns) => l(env, fns) - r(env, fns);
        case "*": return (env, fns) => l(env, fns) * r(env, fns);
        case "/": return (env, fns) => l(env, fns) / r(env, fns);
        case "^": return (env, fns) => Math.pow(l(env, fns), r(env, fns));
      }
    }
  }
}

export type CompiledFormulas = (values: Env, fns: FnEnv, extraEnv?: Env) => { x: number; y: number };

/**
 * Compile defs + x + y. The environment is `{...extraEnv, ...values}` (extraEnv plays the
 * role of fixed constants / t), then each def is evaluated in order, as evaluateDefs does.
 */
export function compileFormulas(defs: { name: string; expr: Expr }[], x: Expr, y: Expr): CompiledFormulas {
  const cdefs = defs.map((d) => ({ name: d.name, f: compile(d.expr) }));
  const cx = compile(x);
  const cy = compile(y);
  return (values, fns, extraEnv) => {
    const env: Env = extraEnv ? { ...extraEnv, ...values } : { ...values };
    for (const d of cdefs) env[d.name] = d.f(env, fns);
    return { x: cx(env, fns), y: cy(env, fns) };
  };
}

/**
 * Structural equality of two expressions (kinds, operators, names, numeric values).
 * Presentation-only fields (`mask`, `reveal`) are ignored; NaN equals NaN.
 */
export function equal(a: Expr, b: Expr): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "num":
      return Object.is(a.value, (b as typeof a).value) || a.value === (b as typeof a).value;
    case "var":
      return a.name === (b as typeof a).name;
    case "neg":
      return equal(a.arg, (b as typeof a).arg);
    case "fn":
      return a.fn === (b as typeof a).fn && equal(a.arg, (b as typeof a).arg);
    case "call":
      return a.name === (b as typeof a).name && equal(a.arg, (b as typeof a).arg);
    case "bin": {
      const o = b as typeof a;
      return a.op === o.op && equal(a.left, o.left) && equal(a.right, o.right);
    }
  }
}
