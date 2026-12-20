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
