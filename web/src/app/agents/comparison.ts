import type { Branch } from "./report";

export const failed = (n: Branch) => n.report.reported_error || n.report.error_steps.length > 0;
const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 8,
  minimumFractionDigits: 2,
});
export const price = (n: number | null) => (n === null ? "Unknown" : money.format(n));

export function costSummary(nodes: Branch[]) {
  const partial = nodes.some(
    (n) => n.report.reported_cost_usd === null || n.report.missing_cost_steps.length > 0,
  );
  const unresolved = nodes.some((n) => n.report.handoffs.some((h) => h.status !== "embedded"));
  const total = nodes.reduce((sum, n) => sum + (n.report.reported_cost_usd ?? 0), 0);
  return { total, partial, unresolved };
}

export function costChange(before: Branch[], after: Branch[]) {
  const a = costSummary(before),
    b = costSummary(after);
  if (a.partial || a.unresolved || b.partial || b.unresolved) return "Incomplete costs";
  // Ignore arithmetic noise below the displayed USD precision.
  const delta = Number((b.total - a.total).toFixed(8));
  if (delta === 0) return price(0);
  return (delta > 0 ? "+" : "") + price(delta);
}

function differences(a: Branch, b: Branch) {
  const changes: string[] = [];
  if (failed(a) !== failed(b)) changes.push(failed(b) ? "New error" : "Error cleared");
  else if (a.report.error_steps.length !== b.report.error_steps.length)
    changes.push(
      "Error steps " + a.report.error_steps.length + " → " + b.report.error_steps.length,
    );
  if (a.via.length !== b.via.length)
    changes.push("Handoffs " + a.via.length + " → " + b.via.length);
  for (const status of ["external", "missing"]) {
    const count = (n: Branch) => n.report.handoffs.filter((h) => h.status === status).length;
    const old = count(a),
      next = count(b);
    if (old !== next)
      changes.push((status === "external" ? "External" : "Missing") + " " + old + " → " + next);
  }
  if (a.report.ending !== b.report.ending)
    changes.push((a.report.ending + " → " + b.report.ending).replaceAll("_", " "));
  const cost = (n: Branch) =>
    price(n.report.reported_cost_usd) + (n.report.missing_cost_steps.length ? " + ?" : "");
  if (cost(a) !== cost(b)) {
    changes.push(cost(a) + " → " + cost(b));
  } else {
    // Several changes below the per-agent display precision may add up to a visible delta.
    const before = a.report.reported_cost_usd,
      after = b.report.reported_cost_usd;
    if (before !== null && after !== null && before !== after) {
      changes.push(after > before ? "Cost up < $0.00000001" : "Cost down < $0.00000001");
    }
  }
  return changes;
}

export interface Change {
  path: string;
  baseline?: Branch;
  candidate?: Branch;
  changes: string[];
}

// IDs resolve links within a report but may be regenerated on the next run.
// Only descend through uniquely paired names. Ambiguity propagates to descendants.
export function compareAgents(baseline: Branch, candidate: Branch) {
  const rows: Change[] = [];
  function visit(left: Branch[], right: Branch[], prefix: string, ambiguous = false) {
    const names = new Set([...left, ...right].map((n) => n.report.agent));
    for (const name of names) {
      const a = left.filter((n) => n.report.agent === name),
        b = right.filter((n) => n.report.agent === name);
      const path = prefix + name;
      if (!ambiguous && a.length === 1 && b.length === 1) {
        const before = a[0]!,
          after = b[0]!;
        const changes = differences(before, after);
        if (changes.length) rows.push({ path, baseline: before, candidate: after, changes });
        visit(before.children, after.children, path + " / ");
        continue;
      }
      const uncertain = ambiguous || (a.length > 0 && b.length > 0);
      for (const node of [...a, ...b]) {
        const prior = a.includes(node);
        const id =
          uncertain || a.length > 1 || b.length > 1 ? " [" + node.report.trajectory_id + "]" : "";
        rows.push({
          path: path + id,
          [prior ? "baseline" : "candidate"]: node,
          changes: [uncertain ? "Unpaired" : prior ? "Removed" : "Added"],
        });
        visit(prior ? node.children : [], prior ? [] : node.children, path + id + " / ", uncertain);
      }
    }
  }
  visit([baseline], [candidate], "");
  return rows;
}
