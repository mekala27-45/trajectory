import { test, expect } from "@playwright/test";
import {
  compare,
  compareMatrix,
  matrixPolicy,
  panelsFor,
  defaultPolicy,
  pinBaseline,
  type Observation,
} from "../src/lib/reliability";
import { replay, example, limit } from "../src/app/reliability/replay";

function fixture() {
  const rows: Observation[] = ["A", "B", "C"].map((model) => ({
    id: model,
    model,
    seed: 1,
    suite: "fixtures",
    task_id: "test-order",
    backend: "docker",
    status: "completed",
    solved: true,
    tests_total: 2,
    tests_passed: 2,
    verifier_sha256: "1".repeat(64),
    steps: 1,
    premature_termination: false,
    failure_modes: [],
  }));
  const panel = panelsFor(rows)[0]!;
  const policy = pinBaseline(rows, defaultPolicy(panel));
  return { rows, policy, matrix: matrixPolicy(panel, policy) };
}

test("a saved verifier detects shared changes without changing the demo history", () => {
  expect(example("original").passed).toBe(true);
  for (const mode of ["changed", "missing"] as const) {
    const result = example(mode);
    expect(result.passed).toBe(false);
    expect(result.count).toBe(1);
    expect(result.pairs[0]).toMatchObject({ policyMismatch: true, outcome: "unpaired" });
  }
});

test("file replay uses the pair and matrix scorers including original pins", () => {
  const { rows, policy, matrix } = fixture();
  rows[2]!.verifier_sha256 = "2".repeat(64);
  const runs = JSON.stringify(rows);
  expect(replay(JSON.stringify(policy), runs)).toEqual(compare(rows, policy));
  const result = replay(JSON.stringify(matrix), runs);
  expect(result).toEqual(compareMatrix(rows, matrix));
  expect(result.passed).toBe(false);
  expect("reports" in result && result.reports.map((r) => r.passed)).toEqual([true, false]);
  const changed = rows.map((r) => ({ ...r, verifier_sha256: "2".repeat(64) }));
  expect(replay(JSON.stringify(policy), JSON.stringify(changed)).passed).toBe(false);
});

test("bad files, misspelled settings and excessive inputs are refused", () => {
  const { rows, policy } = fixture();
  const runs = JSON.stringify(rows);
  expect(() => replay("{", runs)).toThrow("valid JSON");
  expect(() => replay(" ".repeat(limit + 1), runs)).toThrow("5 MiB");
  expect(() => replay(JSON.stringify(policy), "{}")).toThrow("run summaries");
  for (const bad of [
    { ...policy, protectedTask: ["test-order"] },
    { ...policy, trials: [{ task: "test-order", seed: 1, verifier_sha: "2".repeat(64) }] },
  ])
    expect(() => replay(JSON.stringify(bad), runs)).toThrow("Unexpected policy field");
  expect(() =>
    replay(JSON.stringify({ ...policy, trials: Array(501).fill(policy.trials[0]) }), runs),
  ).toThrow("CLI");
  const conflict = [rows[0], { ...rows[1], verification: { passed: false } }];
  expect(() => replay(JSON.stringify(policy), JSON.stringify(conflict))).toThrow(
    /conflicting verification/i,
  );
});

test("inspect the synthetic change and clear stale decisions on file replacement", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/reliability/");
  await page.waitForLoadState("networkidle");
  const toggle = page.getByText("Replay a saved policy", { exact: true });
  await toggle.click();
  const panel = page.getByRole("region", { name: "Replay decision" });
  await expect(panel.getByRole("status")).toContainText("Hold");
  await panel.getByText(/filter-rows .*Pin mismatch/).click();
  await expect(panel.getByText("a".repeat(64), { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole("button", { name: "Original tests" }).click();
  await expect(panel.getByRole("status")).toContainText("Pass");
  await page.getByRole("button", { name: "Remove both identities" }).click();
  await expect(panel.getByRole("status")).toContainText("Hold");
  await page.getByRole("button", { name: "Use my files" }).click();
  const { rows, matrix } = fixture();
  const file = (name: string, data: unknown) => ({
    name,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  });
  const policyInput = page.getByLabel("Saved policy", { exact: true });
  const runInput = page.getByLabel("Run summaries", { exact: true });
  const check = page.getByRole("button", { name: "Check policy", exact: true });
  await policyInput.setInputFiles(file("policy.json", matrix));
  await expect(check).toBeDisabled();
  await runInput.setInputFiles(file("runs.json", rows));
  await check.click();
  await expect(panel.getByRole("status")).toContainText("2 of 2 candidates passed");
  rows[2]!.verifier_sha256 = null;
  await runInput.setInputFiles(file("changed.json", rows));
  await expect(panel).toHaveCount(0);
  await check.click();
  await expect(panel.getByRole("status")).toContainText("1 of 2 candidates passed");
  await runInput.setInputFiles(file("invalid.json", {}));
  await check.click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("alert").filter({ hasText: "run summaries" })).toBeVisible();
  await toggle.click();
  await toggle.click();
  await expect(panel.getByRole("status")).toContainText("Hold");
  await page.getByRole("button", { name: "Use my files" }).click();
  await expect(check).toBeDisabled();
  await expect(policyInput).toHaveValue("");
});
