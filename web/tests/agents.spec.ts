import { expect, test, type Page } from "@playwright/test";

const root = {
  trajectory_id: "root",
  agent: "Dispatcher",
  ending: "text",
  reported_error: false,
  error_steps: [],
  reported_cost_usd: 0,
  missing_cost_steps: [],
  handoffs: [],
  children: [],
};

async function openReport(page: Page, data: unknown) {
  await page.locator('input[type="file"]').setInputFiles({
    name: "report.json",
    mimeType: "application/json",
    buffer: Buffer.from(typeof data === "string" ? data : JSON.stringify(data)),
  });
}

test("two dispatches share one cost and the error jump reveals a hidden child", async ({
  page,
}) => {
  await page.goto("/agents/");
  const map = page.getByRole("region", { name: "Execution trace" });
  const agent = map.getByRole("button", { name: "Inspect Test runner" });
  await expect(map.getByText("6 handoffs")).toBeVisible();
  await expect(map.getByRole("button", { name: /^Inspect / })).toHaveCount(6);
  await expect(agent).toHaveAttribute("aria-pressed", "true");
  await expect(map.getByText("Steps 3, 5")).toBeVisible();
  await expect(map.getByText("Error at step 3")).toBeVisible();
  await map.getByRole("button", { name: "Collapse Patch author" }).click();
  await expect(agent).toHaveCount(0);
  await expect(map.getByText("$0.091 subtotal")).toBeVisible();
  await expect(map.getByRole("button", { name: /^Test runner ↗/ })).toHaveCount(2);
  await map.getByRole("button", { name: /Find error/ }).click();
  await expect(agent).toHaveAttribute("aria-pressed", "true");
  await map.getByRole("button", { name: "Inspect Docs check" }).press("Enter");
  await expect(map.getByText("Unpriced steps", { exact: true })).toBeVisible();
  await expect(map.getByText("$0.091 subtotal")).toBeVisible();
});

test("local reports distinguish zero from unpriced steps and leave references inert", async ({
  page,
}) => {
  await page.goto("/agents/");
  const map = page.getByRole("region", { name: "Execution trace" });
  await openReport(page, root);
  await expect(map.getByText("$0.00 reported")).toBeVisible();
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("example.invalid")) requests.push(r.url());
  });
  await openReport(page, {
    ...root,
    agent: "<img src='https://example.invalid/a'>",
    reported_cost_usd: null,
    missing_cost_steps: [2],
    handoffs: [
      { step_id: 2, status: "external", trajectory_id: "https://example.invalid/ref" },
      { step_id: 3, status: "missing", trajectory_id: "lost" },
    ],
  });
  await expect(map.getByText("Unknown subtotal")).toBeVisible();
  await expect(map.getByText("external https://example.invalid/ref")).toBeVisible();
  await expect(map.getByText("missing lost")).toBeVisible();
  await expect(map.locator("a,img")).toHaveCount(0);
  expect(requests).toEqual([]);
  await page.getByRole("button", { name: "Reset example" }).click();
  await expect(map.getByText("Synthetic example")).toBeVisible();
});

test("invalid or oversized reports preserve the last valid selection", async ({ page }) => {
  await page.goto("/agents/");
  await openReport(page, root);
  const heading = page.getByRole("heading", { name: "Dispatcher" });
  await expect(heading).toBeVisible();
  const alert = page.getByRole("alert").filter({ hasText: "Current map retained" });
  await openReport(page, "{");
  await expect(alert).toContainText("valid JSON");
  await openReport(page, { ...root, children: [root, root] });
  await expect(alert).toContainText("Expected JSON");
  await openReport(page, {
    ...root,
    children: Array.from({ length: 250 }, (_, i) => ({ ...root, trajectory_id: String(i) })),
  });
  await expect(alert).toContainText("Map limit");
  await openReport(page, " ".repeat(1024 * 1024 + 1));
  await expect(alert).toContainText("1 MiB");
  await expect(heading).toBeVisible();
});

test("resizing keeps the selected node inside the scrollable map", async ({ page }) => {
  await page.goto("/agents/");
  const node = page.getByRole("button", { name: "Inspect Test runner" });
  await expect(node).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(node).toBeInViewport({ ratio: 0.99 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

async function compare(page: Page, candidate: unknown) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Compare report" }).click();
  await (
    await chooser
  ).setFiles({
    name: "candidate.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(candidate)),
  });
}

test("comparison pairs unique paths across new IDs and reordered siblings", async ({ page }) => {
  await page.goto("/agents/");
  const child = { ...root, agent: "Worker", trajectory_id: "abc", reported_cost_usd: 0.07 };
  const sibling = { ...root, agent: "Planner", trajectory_id: "def" };
  const link = { step_id: 3, status: "embedded", trajectory_id: "abc" };
  await openReport(page, {
    ...root,
    children: [child, sibling],
    handoffs: [link, { ...link, step_id: 5 }],
  });
  await compare(page, {
    ...root,
    trajectory_id: "next",
    children: [
      sibling,
      { ...child, trajectory_id: "xyz", error_steps: [4], reported_cost_usd: 0.09 },
    ],
    handoffs: [{ ...link, trajectory_id: "xyz" }],
  });
  const panel = page.getByRole("region", { name: "Run comparison" });
  await expect(panel.getByText("+$0.02", { exact: true })).toBeVisible();
  await expect(panel.getByText("New error")).toBeVisible();
  await expect(panel.getByText("Handoffs 2 → 1")).toBeVisible();
  await expect(panel.getByText(/Planner/)).toHaveCount(0);
  await panel.getByRole("button", { name: "Baseline for Dispatcher / Worker" }).click();
  await expect(page.getByText("Steps 3, 5")).toBeVisible();
  await panel.getByRole("button", { name: "Candidate for Dispatcher / Worker" }).click();
  await expect(page.getByText("Error at step 4")).toBeVisible();
  await compare(page, { ...root, reported_cost_usd: -1 });
  await expect(page.getByText(/Current map retained/)).toBeVisible();
  await expect(panel.getByText("New error")).toBeVisible();
  await panel.getByRole("button", { name: "Close comparison" }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByText("$0.07 reported")).toBeVisible();
});

test("duplicate names cannot produce a paired error and missing prices suppress the delta", async ({
  page,
}) => {
  await page.goto("/agents/");
  const worker = { ...root, agent: "Worker", trajectory_id: "one" };
  await openReport(page, { ...root, children: [worker, { ...worker, trajectory_id: "two" }] });
  await compare(page, {
    ...root,
    children: [{ ...worker, reported_error: true, missing_cost_steps: [3] }],
  });
  const panel = page.getByRole("region", { name: "Run comparison" });
  await expect(panel.getByText("Unpaired").first()).toBeVisible();
  await expect(panel.getByText("New error")).toHaveCount(0);
  await expect(panel.getByText("Incomplete costs")).toBeVisible();
});

test("an embedded child alone is not a recorded handoff", async ({ page }) => {
  await page.goto("/agents/");
  const report = { ...root, children: [{ ...root, agent: "Planner", trajectory_id: "p" }] };
  await openReport(page, report);
  await compare(page, {
    ...report,
    handoffs: [
      { step_id: 2, status: "embedded", trajectory_id: "p" },
      { step_id: 4, status: "external", trajectory_id: "unknown" },
    ],
  });
  const panel = page.getByRole("region", { name: "Run comparison" });
  await expect(panel.getByText("Handoffs 0 → 1")).toBeVisible();
  await expect(panel.getByText("External 0 → 1")).toBeVisible();
  await expect(panel.getByText("Incomplete costs")).toBeVisible();
});

test("synthetic comparison fits mobile and can be dismissed", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/agents/");
  await page.getByRole("button", { name: "Compare example" }).click();
  const panel = page.getByRole("region", { name: "Run comparison" });
  await expect(panel.getByText("Error cleared")).toBeVisible();
  await expect(panel.getByText("Handoffs 2 → 1")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await panel.getByRole("button", { name: "Close comparison" }).click();
  await expect(page.getByText("Error at step 3")).toBeVisible();
});

test("reordering identical costs does not create a negative zero or a change", async ({ page }) => {
  await page.goto("/agents/");
  const children = [0.1, 0.2, 0.3].map((price, i) => ({
    ...root,
    agent: "Task " + i,
    trajectory_id: String(i),
    reported_cost_usd: price,
  }));
  await openReport(page, { ...root, children });
  await compare(page, { ...root, children: children.reverse() });
  const panel = page.getByRole("region", { name: "Run comparison" });
  await expect(panel.getByText("No changes in the compared fields.")).toBeVisible();
  await expect(panel.locator("b")).toHaveText("$0.00");
  await compare(page, {
    ...root,
    children: [...children.slice(1), { ...root, agent: "Other", trajectory_id: "extra" }],
  });
  await expect(panel.getByText("Added")).toBeVisible();
  await expect(panel.getByText("Removed")).toBeVisible();
  await expect(panel.locator("b")).toHaveText("-$0.30");
});

test("small agent changes still explain a visible cost delta", async ({ page }) => {
  await page.goto("/agents/");
  const run = (cost: number) => ({
    ...root,
    children: ["Writer", "Tester"].map((agent) => ({
      ...root,
      agent,
      trajectory_id: agent,
      reported_cost_usd: cost,
    })),
  });
  await openReport(page, run(0.01));
  await compare(page, run(0.010000004));
  const panel = page.getByRole("region", { name: "Run comparison" });
  await expect(panel.locator("b")).toHaveText("+$0.00000001");
  await expect(panel.getByText("Cost up < $0.00000001")).toHaveCount(2);
  await expect(panel.getByText("No changes in the compared fields.")).toHaveCount(0);
});

test("a child with no reported price makes both views incomplete", async ({ page }) => {
  await page.goto("/agents/");
  const child = { ...root, agent: "Worker", trajectory_id: "w" };
  const baseline = { ...root, reported_cost_usd: 0.25, children: [child] };
  await openReport(page, baseline);
  const tree = page.getByRole("region", { name: "Execution trace" });
  await expect(tree.getByText("$0.25 reported")).toBeVisible();
  await compare(page, { ...baseline, children: [{ ...child, reported_cost_usd: null }] });
  await expect(tree.getByText("$0.25 subtotal")).toBeVisible();
  await expect(page.getByText("Incomplete costs")).toBeVisible();
});
