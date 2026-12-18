import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";

import { panelsFor, defaultPolicy, compare, type Observation } from "../src/lib/reliability";

function example(model: string, seed: number, solved: boolean): Observation {
  return {
    id: model + "-" + seed,
    model,
    seed,
    solved,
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

test("a policy downloaded from the real comparison runs in CI", async ({ page }, info) => {
  const bundle = path.resolve("public/data/runs.json");
  const rows: Observation[] = JSON.parse(readFileSync(bundle, "utf8"));
  const panel = panelsFor(rows).find((p) => p.models.length > 1);
  test.skip(!panel, "Need a comparable panel.");
  const initial = defaultPolicy(panel!);
  const switched = { ...initial, baseline: initial.candidate, candidate: initial.baseline };
  const expected = compare(rows, switched);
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
});
