import { readFileSync, writeFileSync } from "node:fs";
import { connect, register, readRuns, getExperiment, check, pin, snapshot, history } from "./registry.mjs";
import { api, dashboard } from "./server.mjs";

const usage = `Usage: node --experimental-strip-types lab/cli.mjs DB COMMAND
  import NAME CONTRACT RUNS_JSON_OR_FIXTURE_DIRECTORY
  history [MODEL]
  pin REFERENCE BASELINE_MODEL CANDIDATE_MODEL [MIN_PERCENT MAX_LOSSES MAX_ERRORS]
  check TARGET POLICY_JSON
  export NEW_FILE.html
  serve [PORT]`;

function run([file, command, ...args]) {
  if (!file || !command) throw new Error(usage);
  const db = connect(file);
  const [a, b, c, ...limits] = args;
  const out = (value) => process.stdout.write(JSON.stringify(value, null, 2) + "\n");
  let serving = false;
  try {
    if (command === "import" && args.length === 3) out(register(db, a, b, readRuns(c)));
    else if (command === "history" && args.length <= 1) out(history(db, a));
    else if (command === "pin" && [3, 6].includes(args.length)) {
      if (!limits.every((value) => /^\d+$/.test(value))) throw new Error("Invalid integer limits");
      out(pin(getExperiment(db, a), b, c, ...limits.map(Number)));
    } else if (command === "check" && args.length === 2) {
      const policy = JSON.parse(readFileSync(b, "utf8").replace(/^\uFEFF/, ""));
      const report = check(db, a, policy, true);
      out(report);
      if (!report.passed) process.exitCode = 1;
    } else if (command === "export" && args.length === 1) {
      writeFileSync(a, dashboard(snapshot(db)), { flag: "wx" });
    } else if (command === "serve" && args.length < 2) {
      const port = Number(a ?? "4610");
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
      const server = api(db);
      server.on("close", () => db.close());
      server.on("error", (err) => { console.error(err.message); process.exitCode = 2; });
      server.listen(port, "127.0.0.1", () => out({ url: "http://127.0.0.1:" + server.address().port }));
      serving = true;
    } else throw new Error(usage);
  } finally {
    if (!serving) db.close();
  }
}

try {
  run(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
