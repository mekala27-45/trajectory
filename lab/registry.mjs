import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { compare, panelsFor, observation } from "../web/src/lib/reliability.ts";
import { engine } from "./engine.mjs";

export const { review, pin } = engine({ compare, panelsFor });

export function connect(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS experiments (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, contract TEXT NOT NULL,
      digest TEXT NOT NULL, created TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS runs (
      experiment INTEGER NOT NULL REFERENCES experiments(id),
      model TEXT NOT NULL, task TEXT NOT NULL, seed INTEGER NOT NULL,
      run_id TEXT NOT NULL, solved INTEGER NOT NULL, error INTEGER NOT NULL,
      summary TEXT NOT NULL, PRIMARY KEY (experiment, model, task, seed),
      UNIQUE (experiment, run_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS model_history ON runs(model, experiment);
    CREATE TABLE IF NOT EXISTS decisions (
      id INTEGER PRIMARY KEY, created TEXT NOT NULL,
      reference TEXT NOT NULL REFERENCES experiments(name),
      target TEXT NOT NULL REFERENCES experiments(name),
      passed INTEGER NOT NULL, decision TEXT NOT NULL
    ) STRICT;
  `);
  return db;
}

function transaction(db, action, mode = "IMMEDIATE") {
  db.exec("BEGIN " + mode);
  try {
    const result = action();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function readRuns(path) {
  const load = (file) => JSON.parse(readFileSync(file, "utf8"));
  if (!statSync(path).isDirectory()) return load(path);
  return readdirSync(path).filter((p) => p.endsWith(".json")).sort().map((name) => {
    const run = load(join(path, name));
    return observation({
      ...run, model: run.config.model, seed: run.config.seed,
      backend: run.runner_fingerprint.sandbox_backend, steps: run.steps.length,
      tests_passed: run.verification?.tests_passed ?? 0,
      tests_total: run.verification?.tests_total ?? 0,
      premature_termination: run.score?.premature_termination ?? false,
      failure_modes: run.failure_modes.map((f) => f.id),
    });
  });
}

export function register(db, name, contract, input) {
  if (![name, contract].every((s) => typeof s === "string" && /^[a-zA-Z0-9._-]{1,120}$/.test(s)))
    throw new Error("Use 1 to 120 letters, digits, dots, underscores or hyphens for name and contract");
  if (!Array.isArray(input) || panelsFor(input).length !== 1)
    throw new Error("Import one nonempty suite, backend and agent type at a time");
  const rows = input.map(observation).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (rows.some((r) => [r.id, r.task_id, r.model, r.suite].some((s) => s.includes("\0"))))
    throw new Error("Identifiers must not contain NUL");
  const digest = createHash("sha256").update(JSON.stringify([contract, rows])).digest("hex");
  return transaction(db, () => {
    const prior = db.prepare("SELECT digest FROM experiments WHERE name=?").get(name);
    if (prior && prior.digest !== digest) throw new Error("Experiment name already has different data");
    if (!prior) {
      const insert = db.prepare("INSERT INTO experiments(name,contract,digest,created) VALUES(?,?,?,?)");
      const id = insert.run(name, contract, digest, new Date().toISOString()).lastInsertRowid;
      const add = db.prepare("INSERT INTO runs VALUES(?,?,?,?,?,?,?,?)");
      for (const r of rows) {
        add.run(id, r.model, r.task_id, r.seed, r.id, Number(r.solved),
                Number(r.status === "error"), JSON.stringify(r));
      }
    }
    return { name, contract, digest, runs: rows.length, inserted: !prior };
  });
}

export function getExperiment(db, name) {
  const meta = db.prepare("SELECT * FROM experiments WHERE name=?").get(name);
  if (!meta) throw new Error("Unknown experiment: " + name);
  const raw = db.prepare("SELECT summary FROM runs WHERE experiment=? ORDER BY model,task,seed");
  return { ...meta, rows: raw.all(meta.id).map((r) => JSON.parse(r.summary)) };
}

export function history(db, model) {
  return db.prepare(`
      SELECT e.name, e.contract, e.created, r.model, COUNT(*) AS trials,
             SUM(r.solved) AS solved, SUM(r.error) AS errors
      FROM runs r JOIN experiments e ON e.id=r.experiment
      ${model == null ? "" : "WHERE r.model=?"}
      GROUP BY e.id,r.model ORDER BY e.id,r.model
  `).all(...(model == null ? [] : [model]));
}

export function snapshot(db) {
  return transaction(db, () => {
    const labs = db.prepare("SELECT name FROM experiments ORDER BY id").all();
    const decisions = db.prepare("SELECT id,created,decision FROM decisions ORDER BY id DESC").all();
    return {
      schema: 1,
      experiments: labs.map(({ name }) => getExperiment(db, name)),
      history: history(db),
      decisions: decisions.map(({ id, created, decision }) => ({ id, created, ...JSON.parse(decision) })),
    };
  }, "DEFERRED");
}

export function check(db, name, policy, record = false) {
  const report = review(getExperiment(db, policy.reference), getExperiment(db, name), policy);
  if (record) {
    const { passed, issues, count, losses, gains, second, sharedIds, pairedSharedIds, digest } = report;
    const summary = {
      policy, target: name, digest, passed, issues, count, losses, gains, second, sharedIds, pairedSharedIds,
    };
    const add = db.prepare(`
      INSERT INTO decisions(created,reference,target,passed,decision) VALUES(?,?,?,?,?)
    `);
    report.decisionId = add.run(new Date().toISOString(), policy.reference, name,
                                 Number(passed), JSON.stringify(summary)).lastInsertRowid;
  }
  return report;
}
