import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";

import {
  compare,
  compareMatrix,
  defaultPolicy,
  matrixPolicy,
  observation,
  panelsFor,
  pinBaseline,
  type Observation,
} from "../src/lib/reliability";

function example(model: string, seed: number, solved: boolean): Observation {
  return {
    id: model + "-" + seed,
    model,
    seed,
    solved,
    tests_passed: solved ? 3 : 1,
    tests_total: 3,
    task_id: "task",
    suite: "suite",
    backend: "docker",
    status: "completed",
    steps: 3,
    failure_modes: [],
    premature_termination: false,
  };
}

test("a gain cannot hide a loss at the same solve rate", () => {
  const rows = [
    example("A", 0, true),
    example("B", 1, true),
    example("A", 1, false),
    example("B", 0, false),
  ];
  const policy = { ...defaultPolicy(panelsFor(rows)[0]!), minSolvePercent: 50 };
  const result = compare(rows, policy);
  expect(result.losses).toBe(1);
  expect(result.gains).toBe(1);
  expect(result.passed).toBe(false);
  expect(compare(rows, { ...policy, maxLosses: 1 }).passed).toBe(true);
  expect(compare(rows, { ...policy, maxLosses: 1, minSolvePercent: 51 }).passed).toBe(false);
});

test("duplicate, missing and dropped trials cannot silently pass", () => {
  const rows = [
    example("A", 0, true),
    example("B", 0, true),
    example("A", 1, true),
    example("B", 1, true),
  ];
  const policy = defaultPolicy(panelsFor(rows)[0]!);
  expect(compare(rows, policy).passed).toBe(true);
  expect(compare(rows.slice(0, -1), policy).passed).toBe(false);
  expect(compare([...rows, { ...rows[0]!, id: "other" }], policy).passed).toBe(false);
  expect(() => compare([...rows, rows[0]!], policy)).toThrow(/Duplicate/);
  expect(() => compare(rows.slice(0, 2), policy)).toThrow(/Trial list/);
  expect(() => compare(rows, { ...policy, maxLosses: -1 })).toThrow(/integer/);
  expect(() => compare(rows, { ...policy, candidate: policy.baseline })).toThrow(/different/);
});

test("agent type and backend are separate, errors stay in the denominator", () => {
  const rows: Observation[] = [
    example("A", 0, false),
    { ...example("B", 0, false), status: "error" },
    example("stub:A", 0, true),
    { ...example("C", 0, true), backend: "local" },
  ];
  const panels = panelsFor(rows);
  expect(panels).toHaveLength(3);
  const policy = {
    ...defaultPolicy(panels.find((p) => p.models.length === 2)!),
    minSolvePercent: 0,
  };
  const result = compare(rows, policy);
  expect(result.count).toBe(1);
  expect(result.second.errors).toBe(1);
  expect(result.passed).toBe(false);
  expect(compare(rows, { ...policy, maxErrors: 1 }).passed).toBe(true);
  expect(() => compare(rows, { ...policy, candidate: "stub:A" })).toThrow(/different/);
});

test("a solved verdict needs a complete positive test count", () => {
  const a = example("A", 0, true);
  const b = example("B", 0, true);
  const policy = defaultPolicy(panelsFor([a, b])[0]!);
  const invalid = [
    { tests_passed: 0 },
    { tests_total: 4 },
    { tests_passed: 0, tests_total: 0 },
    { solved: false, tests_passed: 4 },
    { solved: false, tests_passed: -1 },
    { solved: false, tests_passed: 1.5 },
    { solved: false, tests_total: 3.5 },
    { solved: false, tests_total: Number.MAX_SAFE_INTEGER + 1 },
  ];
  for (const change of invalid) {
    expect(() => compare([a, { ...b, ...change }], policy)).toThrow(/test counts.*B-0/i);
    expect(() => panelsFor([{ ...a, ...change }, b])).toThrow(/test counts.*A-0/i);
  }
});

test("test counts cannot promote an unsolved verdict or erase an unverified run", () => {
  const a = example("A", 0, true);
  const b = { ...example("B", 0, true), solved: false };
  const policy = defaultPolicy(panelsFor([a, b])[0]!);
  const veto = compare([a, b], policy);
  expect(veto.losses).toBe(1);
  expect(veto.second.solved).toBe(0);
  const missing: Observation = { ...b, tests_passed: 0, tests_total: 0, status: "error" };
  const report = compare([a, missing], policy);
  expect(report.count).toBe(1);
  expect(report.losses).toBe(1);
  expect(report.second.errors).toBe(1);
  expect(report.passed).toBe(false);
});

test("different positive test totals put a trial on hold even when both agents solved it", () => {
  const a = example("A", 0, true);
  const b = { ...example("B", 0, true), tests_passed: 1, tests_total: 1 };
  const rows = [a, b, example("A", 1, true), example("B", 1, true)];
  const result = compare(rows, defaultPolicy(panelsFor(rows)[0]!));
  expect(result.passed).toBe(false);
  expect(result.issues).toEqual(["Hidden test totals differ"]);
  expect(result.count).toBe(1);
  expect(result.pairs[0]).toMatchObject({ outcome: "unpaired", differentTotals: true });
  expect(result.first.solved).toBe(1);
  expect(result.second.solved).toBe(1);
});

test("same test count cannot hide a different verifier", () => {
  const { rows, policy } = candidates();
  const runs = rows.map((row) => ({
    ...row,
    verifier_sha256: (row.model === "C" && row.seed === 0 ? "b" : "a").repeat(64),
  }));
  const result = compareMatrix(runs, policy);
  expect(result.passed).toBe(false);
  expect(result.reports[0]!.passed).toBe(true);
  const held = result.reports[1]!;
  expect(held.issues).toContain("Verifier identities differ");
  expect(held.count).toBe(1);
  expect(held.losses).toBe(0);
  expect(held.pairs.find((pair) => pair.seed === 0)).toMatchObject({
    outcome: "unpaired",
    verifier: "different",
    candidate: { verifier_sha256: "b".repeat(64) },
  });
});

test("legacy pairs remain visible but mixing known and unknown identities blocks release", () => {
  const a = example("A", 0, true);
  const b = example("B", 0, true);
  const policy = defaultPolicy(panelsFor([a, b])[0]!);
  const legacy = compare([a, { ...b, verifier_sha256: null }], policy);
  expect(legacy.passed).toBe(true);
  expect(legacy.pairs[0]!.verifier).toBe("unknown");
  const known = { ...a, verifier_sha256: "1".repeat(64) };
  const mixed = compare([known, b], policy);
  expect(mixed.passed).toBe(false);
  expect(mixed.count).toBe(0);
  expect(mixed.issues).toEqual(["Verifier identity missing on one side"]);
  expect(compare([known, { ...b, verifier_sha256: known.verifier_sha256 }], policy).passed).toBe(
    true,
  );
  for (const invalid of ["", "abc", "x".repeat(64), "a".repeat(64) + "\n", 1, ["a".repeat(64)]]) {
    expect(() => compare([a, { ...b, verifier_sha256: invalid as string }], policy)).toThrow(
      /verifier.*B-0/i,
    );
  }
});

test("a saved policy detects a shared verifier change or loss even with equal scores", () => {
  const rows = [0, 1].flatMap((seed) =>
    ["A", "B", "C"].map((model) => ({
      ...example(model, seed, true),
      verifier_sha256: (seed ? "b" : "a").repeat(64),
    })),
  );
  const panel = panelsFor(rows)[0]!;
  const original = defaultPolicy(panel);
  const policy = pinBaseline(rows, original);
  expect(original.trials[0]).not.toHaveProperty("verifier_sha256");
  expect(compare(rows, policy).passed).toBe(true);
  for (const digest of ["c".repeat(64), null]) {
    const rerun = rows.map((r) => (r.seed ? r : { ...r, verifier_sha256: digest }));
    expect(compare(rerun, original).passed).toBe(true);
    const result = compareMatrix(rerun, matrixPolicy(panel, policy));
    expect(result.passed).toBe(false);
    for (const report of result.reports) {
      expect(report.count).toBe(1);
      expect(report.pairs[0]).toMatchObject({ outcome: "unpaired", policyMismatch: true });
      expect(report.issues).toEqual(["Verifier does not match saved policy"]);
      expect(report.seedSensitivity).toBeNull();
    }
    expect(pinBaseline(rerun, policy)).toEqual(policy);
  }
});

test("pins follow the chosen baseline, task and seed independent of order", () => {
  const a = { ...example("A", 0, true), verifier_sha256: "a".repeat(64) };
  const b = { ...example("B", 0, true), verifier_sha256: "b".repeat(64) };
  const rows = [a, b, { ...a, id: "copy", backend: "local" as const }];
  const policy = defaultPolicy(panelsFor(rows).find((p) => p.backend === "docker")!);
  expect(pinBaseline(rows, policy).trials[0]!.verifier_sha256).toBe(a.verifier_sha256);
  const swapped = pinBaseline(rows, { ...policy, baseline: "B", candidate: "A" });
  expect(swapped.trials[0]!.verifier_sha256).toBe(b.verifier_sha256);
  const repeated = pinBaseline([...rows, { ...a, id: "retry" }], policy);
  expect(repeated.trials[0]).not.toHaveProperty("verifier_sha256");
  for (const invalid of ["", "x".repeat(64), null, 0, [a.verifier_sha256]]) {
    const trials = [{ task: "task", seed: 0, verifier_sha256: invalid as string }];
    expect(() => compare(rows, { ...policy, trials })).toThrow(/verifier identity in policy/);
  }
});

test("the CLI pins only complete, consistent evidence and never silently replaces a pin", () => {
  const a = { ...example("A", 0, true), verification: { verifier_sha256: "a".repeat(64) } };
  const b = { ...example("B", 0, true), verifier_sha256: a.verification.verifier_sha256 };
  const panel = panelsFor([a, b])[0]!;
  const file = test.info().outputPath("policy.json");
  const bundle = test.info().outputPath("runs.json");
  const run = (rows: Observation[], ...args: string[]) => {
    writeFileSync(bundle, JSON.stringify(rows));
    return spawnSync(
      process.execPath,
      ["--experimental-strip-types", "scripts/reliability.mjs", bundle, file, ...args],
      { encoding: "utf8" },
    );
  };
  const draft = defaultPolicy(panel);
  for (const input of [draft, matrixPolicy(panel, draft)]) {
    writeFileSync(file, JSON.stringify(input));
    const result = run([a, b], "--pin-verifiers");
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(pinBaseline([a, b], input));
    writeFileSync(file, result.stdout);
    expect(run([a, b]).status).toBe(0);
    const changed = [a, b].map((r) => ({
      ...example(r.model, 0, true),
      verifier_sha256: "b".repeat(64),
    }));
    expect(run(changed).status).toBe(1);
    const invalid = run(changed, "--pin-verifiers");
    expect(invalid.status).toBe(2);
    expect(invalid.stdout).toBe("");
    writeFileSync(file, JSON.stringify(input));
    const missing = run([example("A", 0, true), example("B", 0, true)], "--pin-verifiers");
    expect(missing.status).toBe(2);
    expect(missing.stdout).toBe("");
  }
});

test("nested grades must agree with the summary before flattening", () => {
  const solved = example("B", 0, true);
  const veto = { ...solved, solved: false };
  const verification = { passed: false, tests_passed: 3, tests_total: 3 };
  expect(observation({ ...veto, verification })).toEqual(veto);
  const ungraded = { ...veto, tests_passed: 0, tests_total: 0 };
  expect(observation({ ...ungraded, verification: null })).toEqual(ungraded);
  for (const nested of [
    verification,
    { tests_passed: 0 },
    { tests_total: 1 },
    { passed: "true" },
    { tests_total: "3" },
    null,
    [],
    false,
  ]) {
    const row = { ...solved, verification: nested };
    expect(() => panelsFor([row])).toThrow(/verification.*B-0/i);
  }
  expect(() => observation({ ...solved, verification })).toThrow(/verification.*B-0/i);
});

test("the CLI rejects conflicting grades before reporting or pinning", () => {
  const digest = "a".repeat(64);
  const a = { ...example("A", 0, true), verifier_sha256: digest };
  const b = {
    ...example("B", 0, true),
    verification: { passed: false, tests_passed: 0, tests_total: 3, verifier_sha256: digest },
  };
  const panel = panelsFor([a, example("B", 0, true)])[0]!;
  const policy = defaultPolicy(panel);
  const file = test.info().outputPath("policy.json");
  const bundle = test.info().outputPath("runs.json");
  writeFileSync(bundle, JSON.stringify([a, b]));
  for (const input of [policy, matrixPolicy(panel, policy)]) {
    writeFileSync(file, JSON.stringify(input));
    for (const args of [[], ["--pin-verifiers"]]) {
      const result = spawnSync(
        process.execPath,
        ["--experimental-strip-types", "scripts/reliability.mjs", bundle, file, ...args],
        { encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toMatch(/verification.*B-0/i);
    }
  }
});

test("the CLI preserves nested verifier identities and rejects conflicts", () => {
  const info = test.info();
  const a = { ...example("A", 0, true), verifier_sha256: "a".repeat(64) };
  const b = { ...example("B", 0, true), verification: { verifier_sha256: "b".repeat(64) } };
  const policy = info.outputPath("policy.json");
  const bundle = info.outputPath("runs.json");
  writeFileSync(policy, JSON.stringify(defaultPolicy(panelsFor([a, b])[0]!)));
  const check = () =>
    spawnSync(
      process.execPath,
      ["--experimental-strip-types", "scripts/reliability.mjs", bundle, policy],
      {
        encoding: "utf8",
      },
    );
  writeFileSync(bundle, JSON.stringify([a, b]));
  const held = check();
  expect(held.status).toBe(1);
  expect(JSON.parse(held.stdout).pairs[0]).toMatchObject({
    verifier: "different",
    candidate: { verifier_sha256: b.verification.verifier_sha256 },
  });
  writeFileSync(bundle, JSON.stringify([a, { ...b, verifier_sha256: a.verifier_sha256 }]));
  const invalid = check();
  expect(invalid.status).toBe(2);
  expect(invalid.stdout).toBe("");
  expect(invalid.stderr).toMatch(/Conflicting verifier identities.*B-0/);
});

test("the CLI rejects missing or contradictory counts before emitting a report", () => {
  const info = test.info();
  const rows = [example("A", 0, true), example("B", 0, true)];
  const policy = info.outputPath("policy.json");
  const bundle = info.outputPath("runs.json");
  writeFileSync(policy, JSON.stringify(defaultPolicy(panelsFor(rows)[0]!)));
  for (const tests_passed of [0, undefined, null, "3"]) {
    writeFileSync(bundle, JSON.stringify([rows[0], { ...rows[1], tests_passed }]));
    const result = spawnSync(
      process.execPath,
      ["--experimental-strip-types", "scripts/reliability.mjs", bundle, policy],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/test counts.*B-0/i);
  }
});

function candidates() {
  const rows = [
    example("A", 0, true),
    example("B", 0, true),
    example("C", 0, false),
    { ...example("A", 1, false), task_id: "other" },
    { ...example("B", 1, false), task_id: "other" },
    { ...example("C", 1, true), task_id: "other" },
  ];
  const panel = panelsFor(rows)[0]!;
  const policy = matrixPolicy(panel, {
    ...defaultPolicy(panel),
    minSolvePercent: 50,
    maxLosses: 1,
  });
  return { rows, policy };
}

test("a protected loss holds only the affected candidate and the whole matrix", () => {
  const { rows, policy } = candidates();
  expect(compareMatrix(rows, policy).passed).toBe(true);
  const strict = { ...policy, protectedTasks: ["task"] };
  const result = compareMatrix(rows, strict);
  expect(result.passed).toBe(false);
  expect(result.reports.map((report) => report.passed)).toEqual([true, false]);
  expect(result.reports[1]).toMatchObject({
    gains: 1,
    losses: 1,
    protectedLosses: 1,
    issues: ["Lost a protected task"],
  });
  for (const report of result.reports) expect(report).toEqual(compare(rows, report.policy));
  expect(compareMatrix([...rows].reverse(), strict)).toEqual(result);
  expect(compareMatrix(rows, { ...policy, protectedTasks: ["other"] }).passed).toBe(true);
});

test("matrix policies pin the roster and reject invalid task protection", () => {
  const { rows, policy } = candidates();
  for (const names of [[], ["B"], ["B", "B"], ["A", "B"], ["C", "new"]]) {
    expect(() => compareMatrix(rows, { ...policy, candidates: names })).toThrow(/roster/);
  }
  for (const protectedTasks of [["missing"], ["task", "task"]]) {
    expect(() => compareMatrix(rows, { ...policy, protectedTasks })).toThrow(/protected tasks/);
  }
  const missing = rows.filter((run) => run.model !== "C");
  expect(() => compareMatrix(missing, policy)).toThrow(/roster/);
  expect(() => compareMatrix([...rows, example("D", 1, true)], policy)).toThrow(/Trial list/);
  expect(() => compareMatrix([...rows, example("D", 0, true)], policy)).toThrow(/roster/);
  const subset = compareMatrix(rows.slice(0, -1), policy);
  expect(subset.reports[1]?.issues).toContain("Missing or repeated trials");
  expect(subset.reports[0]?.passed).toBe(true);
  expect(subset.passed).toBe(false);
});

test("the matrix CLI distinguishes pass, hold and invalid policies", () => {
  const { rows, policy } = candidates();
  const bundle = test.info().outputPath("runs.json");
  const file = test.info().outputPath("matrix-policy.json");
  writeFileSync(bundle, JSON.stringify(rows));
  const cases: [Partial<typeof policy> & { candidate?: string }, number][] = [
    [{}, 0],
    [{ protectedTasks: ["task"] }, 1],
    [{ candidates: ["B"] }, 2],
    [{ candidate: "B" }, 2],
  ];
  for (const [change, status] of cases) {
    const input = { ...policy, ...change };
    writeFileSync(file, JSON.stringify(input));
    const result = spawnSync(
      process.execPath,
      ["--experimental-strip-types", "scripts/reliability.mjs", bundle, file],
      { encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(status);
    if (status === 2) expect(result.stdout).toBe("");
    else expect(JSON.parse(result.stdout)).toEqual(compareMatrix(rows, input));
  }
});

test("a policy downloaded from the real comparison runs in CI", async ({ page }, info) => {
  const bundle = path.resolve("public/data/runs.json");
  const rows: Observation[] = JSON.parse(readFileSync(bundle, "utf8"));
  const panel = panelsFor(rows).find((p) => p.models.length > 1);
  test.skip(!panel, "Need a comparable panel.");
  const initial = defaultPolicy(panel!);
  const switched = { ...initial, baseline: initial.candidate, candidate: initial.baseline };
  const expected = compare(rows, pinBaseline(rows, switched));
  const cli = ["--experimental-strip-types", "scripts/reliability.mjs", bundle];
  const listed = JSON.parse(execFileSync(process.execPath, cli, { encoding: "utf8" }));
  expect(listed).toContainEqual(panel);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/reliability/");
  await page.waitForLoadState("networkidle");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "Swap" }).click();
  await expect(page.getByRole("combobox", { name: "Baseline" })).toHaveValue(switched.baseline);
  await page.getByRole("button", { name: /^Lost / }).click();
  await expect(page.getByRole("article")).toHaveCount(expected.losses);
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export policy" }).click();
  const file = info.outputPath("policy.json");
  await (await downloaded).saveAs(file);
  const result = spawnSync(process.execPath, [...cli, file], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(expected.passed ? 0 : 1);
  expect(JSON.parse(result.stdout)).toEqual(expected);

  const reportDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export report" }).click();
  const reportPath = info.outputPath("comparison.json");
  await (await reportDownload).saveAs(reportPath);
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  expect(report).toEqual(JSON.parse(result.stdout));
  await page.getByRole("button", { name: /^All / }).click();
  const rowsWithRuns = expected.pairs.flatMap((pair) =>
    [pair.baseline, pair.candidate].filter((run) => run !== undefined),
  );
  const evidence = page.getByRole("article").getByText(/hidden tests passed|No test count/);
  await expect(evidence).toHaveCount(rowsWithRuns.length);
});

test("matrix selection, protected tasks and downloads agree with the CLI", async ({
  page,
}, info) => {
  const bundle = path.resolve("public/data/runs.json");
  const rows: Observation[] = JSON.parse(readFileSync(bundle, "utf8"));
  const panel = panelsFor(rows).find((p) => p.models.length > 1);
  test.skip(!panel, "Need a comparable panel.");
  const draft = matrixPolicy(panel!, pinBaseline(rows, defaultPolicy(panel!)));
  const name = draft.candidates.at(-1)!;
  const task = draft.trials[0]!.task;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/reliability/");
  await page.waitForLoadState("networkidle");
  const matrix = page.getByRole("region", { name: "Release matrix" });
  await expect(matrix.getByRole("button", { name: /^Inspect / })).toHaveCount(
    draft.candidates.length,
  );
  await matrix.getByRole("button", { name: "Inspect " + name, exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Candidate" })).toHaveValue(name);
  await matrix.getByText(/Protect critical tasks/).click();
  const protect = matrix.getByRole("checkbox", { name: "Protect " + task, exact: true });
  await protect.check();
  await expect(protect).toBeChecked();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(1);
  const download = async (label: string, filename: string) => {
    const pending = page.waitForEvent("download");
    await matrix.getByRole("button", { name: label }).click();
    const file = info.outputPath(filename);
    await (await pending).saveAs(file);
    return file;
  };
  const file = await download("Export matrix policy", "matrix-policy.json");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ...draft, protectedTasks: [task] });
  const output = await download("Export matrix report", "matrix-report.json");
  const report = JSON.parse(readFileSync(output, "utf8"));
  const result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "scripts/reliability.mjs", bundle, file],
    { encoding: "utf8" },
  );
  expect(result.status, result.stderr).toBe(report.passed ? 0 : 1);
  expect(JSON.parse(result.stdout)).toEqual(report);
  await protect.uncheck();
  await expect(protect).not.toBeChecked();
});

test("trial inspector follows keyboard selection without changing the release policy", async ({
  page,
}) => {
  const rows: Observation[] = JSON.parse(readFileSync("public/data/runs.json", "utf8"));
  const panel = panelsFor(rows).find((p) => p.models.length > 1)!;
  const report = compare(rows, defaultPolicy(panel));
  test.skip(report.pairs.length < 2, "Need two trials.");
  await page.goto("/reliability/");
  await page.waitForLoadState("networkidle");
  const inspector = page.getByRole("region", { name: "Trial inspector" });
  const trials = inspector.getByRole("radio");
  await expect(trials).toHaveCount(report.pairs.length);
  const first = report.pairs[0]!;
  await trials.first().check();
  await expect(inspector.getByRole("heading")).toHaveText(first.task + " · Seed " + first.seed);
  await trials.first().press("ArrowRight");
  await expect(trials.nth(1)).toBeChecked();
  const second = report.pairs[1]!;
  await expect(inspector.getByRole("heading")).toHaveText(second.task + " · Seed " + second.seed);
  if (second.verifier === "unknown")
    await expect(inspector.getByText(/Neither run recorded a verifier/)).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Baseline" })).toHaveValue(
    report.policy.baseline,
  );
  await page.setViewportSize({ width: 375, height: 800 });
  await trials.last().check();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(376);
  await page.getByRole("button", { name: "Swap", exact: true }).click();
  await expect(inspector.getByText(report.policy.candidate, { exact: true })).toBeVisible();
});
