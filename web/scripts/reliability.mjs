// Node 22.6+ can load this same TypeScript module with --experimental-strip-types.
import { readFileSync } from "node:fs";
import { panelsFor, compare, compareMatrix } from "../src/lib/reliability.ts";

function check([bundle, file, ...extra]) {
  if (!bundle || extra.length)
    throw new Error(
      "Usage: node --experimental-strip-types scripts/reliability.mjs runs.json [policy.json]",
    );
  const runs = JSON.parse(readFileSync(bundle, "utf8"));
  if (!file) {
    process.stdout.write(JSON.stringify(panelsFor(runs), null, 2) + "\n");
    return;
  }
  const policy = JSON.parse(readFileSync(file, "utf8"));
  const result = "candidates" in policy ? compareMatrix(runs, policy) : compare(runs, policy);
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  process.exitCode = result.passed ? 0 : 1;
}

try {
  check(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
