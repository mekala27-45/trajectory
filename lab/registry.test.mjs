import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { connect, register, snapshot, getExperiment, history, review, check, pin } from "./registry.mjs";
import { api, dashboard } from "./server.mjs";

function rows(prefix, model, scores) {
  return scores.flatMap((seeds, task) => seeds.map((solved, seed) => ({
    id: prefix + "/" + task + "/" + seed, model, suite: "example", backend: "docker",
    task_id: "task" + task, seed, solved: Boolean(solved), steps: 3, status: "completed",
    tests_passed: solved ? 3 : 1, tests_total: 3,
    premature_termination: false, failure_modes: [],
  })));
}

const a = rows("a", "one", [[1, 0], [0, 1]]);
const b = rows("b", "one", [[0, 1], [1, 0]]);
function prepare(t) {
  const db = connect(":memory:");
  t.after(() => db.close());
  register(db, "v1", "test", a);
  register(db, "v2", "test", b);
  return db;
}

test("archive fields survive review but a misspelled protection cannot be recorded", (t) => {
  const db = prepare(t);
  const policy = pin(getExperiment(db, "v1"), "one", "one", 50, 2, 0);
  assert.throws(() => check(db, "v2", { ...policy, protectedTask: ["task0"] }, true),
    /Unexpected policy field/);
  assert.equal(snapshot(db).decisions.length, 0);
  const report = check(db, "v2", policy, true);
  assert.equal(report.passed, true);
  assert.deepEqual(report.policy, policy);
  assert.deepEqual(snapshot(db).decisions[0].policy, policy);
});

test("repeated rows must roll back the whole import, reordering is harmless", (t) => {
  const db = prepare(t);
  const before = snapshot(db);
  assert.equal(register(db, "v1", "test", a.slice().reverse()).inserted, false);
  assert.throws(() => register(db, "v3", "test", [...a, { ...a[2], id: "other" }]), /UNIQUE/);
  assert.throws(() => register(db, "v1", "test", b), /different data/);
  assert.throws(() => register(db, "v1", "different", a), /different data/);
  assert.throws(() => register(db, "v3", "test", [a[0], { ...a[1], solved: 1 }]));
  assert.deepEqual(snapshot(db), before);
});

test("common seeds tie while mixing seeds can reverse the lead", (t) => {
  const db = prepare(t);
  const policy = pin(getExperiment(db, "v1"), "one", "one", 50, 0, 0);
  const r = check(db, "v2", policy, true);
  assert.equal(r.passed, false);
  assert.deepEqual([r.losses, r.gains, r.count], [2, 2, 4]);
  assert.deepEqual(r.seedSensitivity.common.map((v) => v.margin), [0, 0]);
  assert.deepEqual(r.seedSensitivity.all.distribution, [
    { margin: -2, count: "1" }, { margin: 0, count: "2" }, { margin: 2, count: "1" },
  ]);
  assert.equal(check(db, "v2", { ...policy, maxLosses: 2 }, true).passed, true);
  assert.deepEqual(snapshot(db).decisions.map((v) => v.passed), [true, false]);
  assert.equal(history(db, "one").length, 2);
  assert.equal(history(db, "missing").length, 0);
  assert.equal(r.pairs[0].candidate.model, "one");
});

test("changed trial list, stale source and incompatible settings cannot pass", (t) => {
  const db = prepare(t);
  const policy = pin(getExperiment(db, "v1"), "one", "one", 0, 9, 9);
  register(db, "missing", "test", b.slice(1));
  register(db, "changed", "new-harness", b);
  register(db, "local", "test", b.map((row) => ({ ...row, backend: "local" })));
  for (const name of ["missing", "changed", "local", "v1"]) {
    assert.throws(() => check(db, name, policy, true));
  }
  assert.throws(() => check(db, "v2", { ...policy, referenceDigest: "old" }), /Baseline/);
  assert.throws(() => check(db, "v2", { ...policy, trials: policy.trials.slice(1) }), /Trial list/);
  assert.throws(() => check(db, "v2", { ...policy, maxLosses: -1 }), /integer/);
  assert.deepEqual(snapshot(db).decisions, []);
});

test("hidden test discrepancies and protected losses block otherwise permissive policies", (t) => {
  const db = prepare(t);
  const policy = pin(getExperiment(db, "v1"), "one", "one", 0, 9, 9);
  assert.throws(() => register(db, "bad", "test", [{ ...a[0], tests_passed: 0 }]), /test counts/);
  register(db, "drift", "test", [{ ...b[0], tests_total: 5 }, ...b.slice(1)]);
  const r = check(db, "drift", policy);
  assert.deepEqual(r.issues, ["Hidden test totals differ"]);
  assert.equal(r.count, 3);
  assert.equal(r.seedSensitivity, null);
  assert.equal(check(db, "v2", policy).passed, true);
  const guarded = check(db, "v2", { ...policy, protectedTasks: ["task0"] }, true);
  assert.equal(guarded.passed, false);
  assert.equal(guarded.protectedLosses, 1);
  assert.deepEqual(snapshot(db).decisions[0].policy.protectedTasks, ["task0"]);
});

test("a panel cannot fill missing candidate trials from another model", (t) => {
  const db = prepare(t);
  register(db, "partial", "test", [...b.slice(1), { ...b[0], model: "two" }]);
  const r = check(db, "partial", pin(getExperiment(db, "v1"), "one", "one", 0, 9, 9));
  assert.equal(r.count, 3);
  assert.equal(r.passed, false);
  assert.equal(r.seedSensitivity, null);
});

test("trial identity survives reordered JSON, but repeated or changed trials do not", (t) => {
  const db = prepare(t);
  const policy = pin(getExperiment(db, "v1"), "one", "one", 50, 2, 0);
  const trials = policy.trials.map(({ task, seed }) => ({ seed, task })).reverse();
  const reordered = { ...policy, trials };
  const expected = check(db, "v2", policy);
  assert.deepEqual(check(db, "v2", reordered), { ...expected, policy: reordered });
  for (const first of [trials[1], { ...trials[0], seed: 20 }, { ...trials[0], extra: true }]) {
    assert.throws(() => check(db, "v2", { ...policy, trials: [first, ...trials.slice(1)] }, true));
  }
  // The candidate covers all pinned trials, but the reference does not contain the extra one.
  register(db, "expanded", "test", [...b, { ...b[0], model: "two", id: "extra", seed: 20 }]);
  assert.throws(() => check(db, "expanded", reordered, true), /Trial list changed/);
  assert.deepEqual(snapshot(db).decisions, []);
});

test("a trial missing from both selected models records a hold, never another model's solve", (t) => {
  const db = prepare(t);
  for (const name of ["before", "after"]) {
    register(db, name, "test", [a[0], { ...a[1], model: "two", solved: true, tests_passed: 3 }]);
  }
  const policy = pin(getExperiment(db, "before"), "one", "one");
  const report = check(db, "after", policy, true);
  assert.equal(report.passed, false);
  assert.deepEqual(report.issues, ["Missing or repeated trials"]);
  assert.deepEqual([report.count, report.first.solved, report.second.solved, report.sharedIds],
                   [1, 1, 1, 1]);
  assert.equal(report.seedSensitivity, null);
  const missing = report.pairs[1];
  assert.deepEqual([missing.task, missing.seed, missing.outcome], ["task0", 1, "unpaired"]);
  assert.deepEqual([missing.baselineCount, missing.candidateCount], [0, 0]);
  assert.equal(missing.baseline, undefined);
  assert.equal(missing.candidate, undefined);
  assert.equal(snapshot(db).decisions[0].passed, false);
});

test("disjoint scripted models retain the whole panel without inventing a paired solve", (t) => {
  const db = prepare(t);
  const runs = rows("trial", "stub:other", [[1, 1, 1]]);
  runs[0].model = "stub:left";
  runs[1].model = "stub:right";
  register(db, "scripted", "test", runs);
  const policy = pin(getExperiment(db, "scripted"), "stub:left", "stub:right", 0);
  const report = check(db, "scripted", policy, true);
  assert.equal(report.passed, false);
  assert.equal(report.count, 0);
  assert.deepEqual(report.pairs.map(p => [p.baselineCount, p.candidateCount]),
                   [[1, 0], [0, 1], [0, 0]]);
  assert.deepEqual([report.first.solved, report.second.solved], [0, 0]);
  assert.ok(!JSON.stringify(report).includes("trial/0/2"));
});

test("shared IDs distinguish paired runs from incompatible evidence", (t) => {
  const db = prepare(t);
  const policy = pin(getExperiment(db, "v1"), "one", "one", 0, 4, 4);
  const retry = structuredClone(a);
  retry[0].tests_passed = retry[0].tests_total = 4;
  retry[1].verifier_sha256 = "a".repeat(64);
  retry[2].id = "new";
  register(db, "mixed", "test", retry);
  const report = check(db, "mixed", policy, true);
  assert.equal(report.passed, false);
  assert.deepEqual(report.pairs.map(p => p.sameId), [true, true, false, true]);
  for (const r of [report, snapshot(db).decisions[0]]) {
    assert.deepEqual([r.count, r.sharedIds, r.pairedSharedIds], [2, 3, 1]);
  }

  register(db, "incompatible", "test", a.map(row => ({ ...row, tests_total: 4, solved: false })));
  const none = check(db, "incompatible", policy, true);
  assert.deepEqual([none.count, none.sharedIds, none.pairedSharedIds], [0, 4, 0]);
  assert.equal(none.seedSensitivity, null);
  assert.equal(none.passed, false);
});

test("namespaced run IDs, recorded error verdicts and blocked tasks remain explicit", (t) => {
  const db = prepare(t);
  const revised = a.map((row) => row.task_id === "task0" ? { ...row, status: "error" } : row);
  register(db, "retry", "test", revised);
  const r = check(db, "retry", pin(getExperiment(db, "v1"), "one", "one"));
  assert.equal(r.sharedIds, 4);
  assert.equal(r.second.solved, 2);
  assert.equal(r.second.errors, 2);
  assert.deepEqual(r.seedSensitivity.blockedTasks, ["task0"]);
  assert.equal(r.seedSensitivity.errorFree.total, "0");
  assert.equal(r.seedSensitivity.all.ties, "4");
});

test("unequal, fixed, repeated and nonoverlapping seeds retain their multiplicity", (t) => {
  const db = prepare(t);
  const left = rows("l", "L", [[0, 0], [1], [1, 0, 1]]);
  const right = rows("r", "R", [[1, 1], [1], [0, 0, 0]]);
  left[2].seed = right[2].seed = 10;
  right[0].status = "error";
  register(db, "mixed", "test", [...left, ...right]);
  const e = getExperiment(db, "mixed");
  const { seedSensitivity: s } = review(e, e, pin(e, "L", "R"));
  assert.deepEqual(s.all.distribution, [{ margin: 0, count: "4" }, { margin: 1, count: "2" }]);
  assert.deepEqual(s.common, []);
  assert.equal(s.errorFree.total, "3");
});

test("bigint counts survive JSON beyond the safe number range", (t) => {
  const db = prepare(t);
  const equal = Array.from({ length: 80 }, () => [1, 0]);
  register(db, "big", "test", [...rows("a", "A", equal), ...rows("b", "B", equal)]);
  const e = getExperiment(db, "big");
  const r = review(e, e, pin(e, "A", "B"));
  assert.equal(JSON.parse(JSON.stringify(r)).seedSensitivity.all.ties, String(2n ** 80n));
});

test("CLI persists decisions across processes and will not overwrite an export", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trajectory-lab-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = (status, ...args) => {
    const r = spawnSync(process.execPath, ["--experimental-strip-types",
      fileURLToPath(new URL("./cli.mjs", import.meta.url)), "history.db", ...args],
      { cwd: dir, encoding: "utf8", timeout: 15000 });
    assert.equal(r.status, status, r.stderr);
    return r.stdout;
  };
  writeFileSync(join(dir, "first.json"), JSON.stringify(a));
  writeFileSync(join(dir, "second.json"), JSON.stringify(b));
  cli(0, "import", "first", "v1", "first.json");
  cli(0, "export", "frozen.html");
  const original = readFileSync(join(dir, "frozen.html"), "utf8");
  cli(0, "import", "second", "v1", "second.json");
  cli(2, "export", "frozen.html");
  assert.equal(readFileSync(join(dir, "frozen.html"), "utf8"), original);
  const policy = cli(0, "pin", "first", "one", "one");
  writeFileSync(join(dir, "policy.json"), policy);
  assert.equal(JSON.parse(cli(1, "check", "second", "policy.json")).decisionId, 1);
  writeFileSync(join(dir, "policy.json"), cli(0, "pin", "first", "one", "one", "50", "2", "0"));
  assert.equal(JSON.parse(cli(0, "check", "second", "policy.json")).decisionId, 2);
  assert.equal(JSON.parse(cli(0, "history")).length, 2);
});

test("loopback API is read-only, validates panels and returns a fresh consistent snapshot", async (t) => {
  const db = prepare(t);
  const server = api(db);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const root = "http://127.0.0.1:" + server.address().port;
  const get = (path) => fetch(root + path);
  assert.equal((await get("/")).status, 200);
  assert.equal((await get("/api/snapshot").then((r) => r.json())).experiments.length, 2);
  assert.equal((await fetch(root + "/api/history", { method: "POST" })).status, 405);
  assert.equal((await get("/unknown")).status, 404);
  const p = pin(getExperiment(db, "v1"), "one", "one");
  const route = "/api/review?target=v2&policy=" + encodeURIComponent(JSON.stringify(p));
  assert.equal((await get(route).then((r) => r.json())).losses, 2);
  assert.equal((await get("/api/review?target=unknown")).status, 422);
  assert.deepEqual(await get("/api/decisions").then((r) => r.json()), []);
  register(db, "v3", "test", [{ ...a[0], task_id: "</script><script>unexpected()</script>" }]);
  assert.equal((await get("/api/history?model=one").then((r) => r.json())).length, 3);
  assert.ok(!dashboard(snapshot(db)).includes("<script>unexpected()"));
});
