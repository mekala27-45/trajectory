// Node 22.6+ can load this same TypeScript module with --experimental-strip-types.
import { readFileSync } from "node:fs";
import { panelsFor, compare, compareMatrix, pinBaseline } from "../src/lib/reliability.ts";

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
}

function check([bundle, file, option, ...extra]) {
  if (!bundle || extra.length || (option !== undefined && option !== "--pin-verifiers"))
    throw new Error(
      "Usage: node --experimental-strip-types scripts/reliability.mjs runs.json [policy.json [--pin-verifiers]]",
    );
  const runs = readJson(bundle);
  if (!file) {
    process.stdout.write(JSON.stringify(panelsFor(runs), null, 2) + "\n");
    return;
  }
  const policy = readJson(file);
  const result = "candidates" in policy ? compareMatrix(runs, policy) : compare(runs, policy);
  if (option === "--pin-verifiers") {
    const reports = "reports" in result ? result.reports : [result];
    if (
      reports.some((r) => r.pairs.some((p) => p.outcome === "unpaired" || p.verifier !== "matched"))
    )
      throw new Error("Pinning requires complete paired trials with matching verifier identities.");
    process.stdout.write(JSON.stringify(pinBaseline(runs, policy), null, 2) + "\n");
    return;
  }
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  process.exitCode = result.passed ? 0 : 1;
}

try {
  check(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
