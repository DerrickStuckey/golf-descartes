// Offline verifier: `npm run verify [-- --seeds N] [-- --only <substring>]`.
//
// Runs every registered check for seeds 0..N-1 (default 300) and exits 1 on any failure.
// Core checks: every classic LEVELS entry, generated with generateHole(level, mulberry32(seed))
// and swept with the engine's full-grid verifyUnique (exactly one perfect setting).
//
// Adding checks (M2, M3): drop a module in scripts/checks/*.ts that exports
// `checks: Check[]` (or a default export of Check[]). It is loaded by a dynamic import of
// the directory listing, so this file never needs editing. Import only TYPES from here
// (`import type { Check } from "../verify"`): a runtime import of this module from a
// check would be a cycle through an async-evaluating module and deadlock.

import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LEVELS, generateHole, mulberry32, type Hole, type Level } from "../app/levels";
import { compileFormulas } from "../app/expr";
import { verifyUnique } from "../app/engine/solve";

export type Check = {
  name: string;
  /** Run once for this seed. Return null on success, or a short failure description. */
  run(seed: number): string | null;
};

/** The check registry. Core checks are registered below; scripts/checks/*.ts add more. */
export const CHECKS: Check[] = [];

export function registerCheck(...checks: Check[]): void {
  CHECKS.push(...checks);
}

/** Milliseconds spent in generation, per check name (reported next to the total). */
const genMs = new Map<string, number>();

/**
 * Exactly-one-perfect-setting check for one generated hole, using the compiled formulas
 * and the default (connected) uniqueness rule. Returns null if the hole is well posed.
 */
export function checkHole(level: Level, hole: Hole): string | null {
  const run = compileFormulas(hole.defs, hole.x, hole.y);
  const r = verifyUnique((s) => run(s.values, s.fns), level.free, hole.solution, hole.target, level.radius);
  if (r.ok) return null;
  const rival = r.rivals[0];
  const what = rival ? ` first rival ${JSON.stringify(rival.values)} ${JSON.stringify(rival.fns)}` : "";
  return `exact=${r.exact} rivals=${r.rivals.length}${what}`;
}

/** The classic-level check: generate from the seed, then sweep. */
export function classicCheck(level: Level): Check {
  const name = `classic/${level.name}`;
  return {
    name,
    run(seed) {
      const t0 = performance.now();
      let hole: Hole;
      try {
        hole = generateHole(level, mulberry32(seed));
      } catch (e) {
        return `generation failed: ${(e as Error).message}`;
      } finally {
        genMs.set(name, (genMs.get(name) ?? 0) + performance.now() - t0);
      }
      return checkHole(level, hole);
    },
  };
}

registerCheck(...LEVELS.map(classicCheck));

/** Load scripts/checks/*.ts (sorted) into the registry. */
export async function loadChecks(dir = join(dirname(fileURLToPath(import.meta.url)), "checks")): Promise<void> {
  if (!existsSync(dir)) return;
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).sort();
  for (const f of files) {
    const mod = (await import(pathToFileURL(join(dir, f)).href)) as { checks?: Check[]; default?: Check[] };
    const found = mod.checks ?? mod.default;
    if (!Array.isArray(found)) throw new Error(`scripts/checks/${f} exports no Check[] (as \`checks\` or default)`);
    registerCheck(...found);
  }
}

type Report = { name: string; failures: number; runs: number; ms: number; examples: string[] };

export function runCheck(check: Check, seeds: number): Report {
  const report: Report = { name: check.name, failures: 0, runs: seeds, ms: 0, examples: [] };
  const t0 = performance.now();
  for (let seed = 0; seed < seeds; seed++) {
    let err: string | null;
    try {
      err = check.run(seed);
    } catch (e) {
      err = `threw: ${(e as Error).message}`;
    }
    if (err !== null) {
      report.failures++;
      if (report.examples.length < 3) report.examples.push(`seed ${seed}: ${err}`);
    }
  }
  report.ms = performance.now() - t0;
  return report;
}

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const seeds = Number(arg("--seeds") ?? 300);
  const only = arg("--only");
  if (!Number.isInteger(seeds) || seeds < 1) throw new Error(`--seeds must be a positive integer`);
  await loadChecks();
  const checks = only ? CHECKS.filter((c) => c.name.includes(only)) : CHECKS;
  if (checks.length === 0) throw new Error(only ? `no check matches "${only}"` : "no checks registered");
  let failed = 0;
  const width = Math.max(...checks.map((c) => c.name.length), 5);
  console.log(`${"check".padEnd(width)}  fail rate        gen ms   total ms  (mean per seed, ${seeds} seeds)`);
  for (const check of checks) {
    const r = runCheck(check, seeds);
    const gen = genMs.get(check.name);
    const rate = `${r.failures}/${r.runs} (${((100 * r.failures) / r.runs).toFixed(1)}%)`;
    console.log(
      `${r.name.padEnd(width)}  ${rate.padEnd(15)}  ${(gen === undefined ? "-" : (gen / seeds).toFixed(2)).padStart(6)}` +
        `   ${(r.ms / seeds).toFixed(2).padStart(8)}`,
    );
    for (const ex of r.examples) console.log(`    ${ex}`);
    if (r.failures) failed++;
  }
  console.log(failed ? `\n${failed} check(s) FAILED` : `\nall ${checks.length} checks passed`);
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
