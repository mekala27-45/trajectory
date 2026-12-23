import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";

const root = path.resolve("..");
const node = (...args: string[]) =>
  execFileSync(process.execPath, ["--experimental-strip-types", ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 40000,
  });

test("registry, API, CLI and exact schedule counts", () => {
  const output = node("--test", "lab/registry.test.mjs");
  expect(output).toContain("loopback API");
});

test("the portable lab works offline across archived experiments", async ({ page }, info) => {
  const errors: string[] = [];
  const network: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("request", (req) => {
    if (req.url().startsWith("http")) network.push(req.url());
  });
  const db = info.outputPath("experiments.db");
  const cli = (...args: string[]) => node("lab/cli.mjs", db, ...args);
  const models = ["sample-1", "sample-2"];
  for (const name of ["before", "after"]) {
    const rows = models.flatMap((model, m) =>
      [0, 1, 2, 3].map((i) => ({
        model,
        suite: "tiny",
        backend: "docker",
        id: [name, model, i].join("/"),
        task_id: "task-" + Math.floor(i / 2),
        seed: i % 2,
        solved: (i === 0 || i === 3) === (name === "before"),
        tests_passed: (i === 0 || i === 3) === (name === "before") ? 3 : 1,
        tests_total: 3,
        steps: 2,
        status: m && i < 2 ? "error" : "completed",
        premature_termination: false,
        failure_modes: [],
      })),
    );
    const filename = info.outputPath(name + ".json");
    writeFileSync(filename, JSON.stringify(rows));
    cli("import", name, "demo", filename);
  }
  const policy = info.outputPath("policy.json");
  writeFileSync(policy, cli("pin", "before", "sample-1", "sample-1", "50", "2", "0"));
  cli("check", "after", policy);
  const report = info.outputPath("review.html");
  cli("export", report);
  for (const width of [390, 1366]) {
    await page.setViewportSize({ width, height: 880 });
    await page.goto(pathToFileURL(report).href);
    await expect(page.locator("#status")).toHaveText("Hold");
    await page.locator("#filter").selectOption("loss");
    await expect(page.locator("#trials tr")).toHaveCount(2);
    await page.locator("#trials button").first().click();
    await expect(page.locator("#detail")).toContainText("before/sample-1");
    await page.getByRole("button", { name: "Seed sensitivity" }).click();
    await expect(page.locator("#sums")).toContainText("4 selections");
    await page.locator("#common button").last().click();
    await expect(page.locator("#liveLead")).toContainText("Tie");
    await page.locator("#choiceRows select").first().selectOption("0");
    await expect(page.locator("#liveLead")).toContainText("Baseline +2");
    await page.locator("#nextModel").selectOption("sample-2");
    await expect(page.locator("#coverage")).toContainText("task-0");
    await page.locator("#errorMode").selectOption("errorFree");
    await expect(page.locator("#sums")).toContainText("0 selections");
    await page.getByRole("button", { name: "History" }).click();
    await expect(page.locator("#history tr")).toHaveCount(4);
    await page.getByRole("button", { name: "Restore #1" }).click();
    await expect(page.locator("#status")).toHaveText("Pass");
    await expect(page.locator("#loss")).toHaveValue("2");
    await page.locator("#protected").selectOption(["task-0"]);
    await expect(page.locator("#issues")).toContainText("Lost a protected task");
    await page.locator("#min").fill("");
    await page.locator("#min").fill("60");
    await expect(page.locator("#status")).toHaveText("Hold");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
  expect(network).toEqual([]);
});

test("an incompatible run ID stays visible outside the paired counts", async ({ page }, info) => {
  const db = info.outputPath("reuse.db");
  const file = info.outputPath("reuse.html");
  for (const name of ["before", "after"]) {
    const input = info.outputPath(name + ".json");
    const row = {
      id: "same-run",
      model: "agent",
      suite: "tiny",
      backend: "docker",
      task_id: "one",
      seed: 0,
      solved: true,
      tests_passed: 3,
      tests_total: 3,
      steps: 2,
      status: "completed",
      premature_termination: false,
      failure_modes: [],
      verifier_sha256: name === "before" ? "a".repeat(64) : "b".repeat(64),
    };
    writeFileSync(input, JSON.stringify([row]));
    node("lab/cli.mjs", db, "import", name, "demo", input);
  }
  node("lab/cli.mjs", db, "export", file);
  await page.goto(pathToFileURL(file).href);
  await expect(page.locator("#status")).toHaveText("Hold");
  await expect(page.locator("#reuse")).toHaveText(
    "0 paired · 0 same IDs · 0 different IDs · 1 ID reused outside paired trials",
  );
  await expect(page.locator("#detail")).toContainText("Verifier identities differ");
  await page.locator("#filter").selectOption("changed");
  await expect(page.locator("#trials tr")).toHaveCount(0);
  await page.locator("#filter").selectOption("unpaired");
  await expect(page.locator("#trials tr")).toHaveCount(1);
  await page.getByRole("button", { name: "Seed sensitivity" }).click();
  await expect(page.locator("#coverage")).toContainText("verifier identities");
});

test("a real panel exports the same recorded counts as the CLI", async ({ page }, info) => {
  const db = info.outputPath("real.db");
  const file = info.outputPath("real.html");
  const cli = (...args: string[]) => node("lab/cli.mjs", db, ...args);
  cli("import", "hosted", "fixture", "fixtures/model-runs");
  cli("export", file);
  await page.goto(pathToFileURL(file).href);
  const download = page.waitForEvent("download");
  await page.locator("#export").click();
  const reportPath = info.outputPath("comparison.json");
  await (await download).saveAs(reportPath);
  const report = JSON.parse(readFileSync(reportPath, "utf8")) as {
    policy: { baseline: string; candidate: string };
    seedSensitivity: { all: { distribution: unknown[] } };
  };
  const runs = path.resolve("public/data/runs.json");
  const args = ["web/scripts/reliability.mjs", runs];
  const panels = JSON.parse(node(...args)) as { scripted: boolean; models: string[] }[];
  const panel = panels.find((p) => !p.scripted && p.models.includes(report.policy.baseline))!;
  expect(panel.models).toContain(report.policy.candidate);
  const full = JSON.parse(readFileSync(runs, "utf8")) as { model: string; seed: number; task_id: string; solved: boolean }[];
  // Brute force every schedule from the actual run bundle, independently of the scorer.
  const groups = new Map<string, number[]>();
  for (const a of full.filter((row) => row.model === report.policy.baseline)) {
    const b = full.find((row) => row.model === report.policy.candidate &&
      row.seed === a.seed && row.task_id === a.task_id)!;
    const values = groups.get(a.task_id) ?? [];
    values.push(Number(b.solved) - Number(a.solved));
    groups.set(a.task_id, values);
  }
  const counts = new Map<number, number>();
  const options = [...groups.values()];
  function walk(i: number, margin: number) {
    if (i === options.length) {
      counts.set(margin, (counts.get(margin) ?? 0) + 1);
      return;
    }
    for (const value of options[i]!) walk(i + 1, margin + value);
  }
  walk(0, 0);
  expect(report.seedSensitivity.all.distribution).toEqual(
    [...counts].sort(([a], [b]) => a - b).map(([margin, n]) => ({ margin, count: String(n) })),
  );
  await page.goto("/reliability/");
  await page.locator("summary").filter({ hasText: "Seed sensitivity" }).click();
  await expect(page.getByRole("region", { name: "Seed sensitivity" })).toBeVisible();
});
