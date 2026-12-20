// Wire format of trajectory_core.atif_report.agent_report. A session ID is
// shared by many agents, so it cannot identify a node or resolve a handoff.
export interface Report {
  trajectory_id: string | null;
  agent: string;
  ending: string;
  reported_error: boolean;
  error_steps: number[];
  reported_cost_usd: number | null;
  missing_cost_steps: number[];
  handoffs: { step_id: number; trajectory_id: string | null; status: string }[];
  children: Report[];
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Expected JSON from trajectory agent-report.");
}

function isStep(n: unknown) {
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0;
}

export function parseReport(input: string): Report {
  const root = JSON.parse(input);
  let count = 0;
  let total = 0;
  function validate(r: Report, depth: number) {
    if (++count > 250 || depth > 24) throw new Error("Map limit exceeded (250 agents, depth 24).");
    check(
      r && typeof r.agent === "string" && r.agent.trim() && typeof r.reported_error === "boolean",
    );
    check(
      (depth === 0 && r.trajectory_id === null) ||
        (typeof r.trajectory_id === "string" && r.trajectory_id.trim()),
    );
    check(["finish", "text", "empty", "no_agent_turn", "tool_calls", "handoff"].includes(r.ending));
    for (const steps of [r.error_steps, r.missing_cost_steps])
      check(Array.isArray(steps) && steps.every(isStep));
    const cost = r.reported_cost_usd;
    check(cost === null || (Number.isFinite(cost) && cost >= 0));
    total += cost ?? 0;
    check(Number.isFinite(total));
    check(Array.isArray(r.children) && Array.isArray(r.handoffs));
    const ids = new Set<string | null>();
    for (const child of r.children) {
      validate(child, depth + 1);
      check(!ids.has(child.trajectory_id));
      ids.add(child.trajectory_id);
    }
    for (const h of r.handoffs) {
      check(h && isStep(h.step_id) && ["embedded", "missing", "external"].includes(h.status));
      check(h.trajectory_id === null || typeof h.trajectory_id === "string");
      check((h.status === "embedded") === ids.has(h.trajectory_id));
    }
  }
  validate(root, 0);
  return root;
}

export interface Branch {
  report: Report;
  key: string;
  parent?: Branch;
  via: number[];
  depth: number;
  children: Branch[];
}

export function branches(root: Report) {
  const all: Branch[] = [];
  function visit(report: Report, key: string, depth: number, parent?: Branch): Branch {
    const via =
      parent?.report.handoffs
        .filter((h) => h.status === "embedded" && h.trajectory_id === report.trajectory_id)
        .map((h) => h.step_id) ?? [];
    const node: Branch = { report, key, depth, parent, via, children: [] };
    all.push(node);
    node.children = report.children.map((child, i) => visit(child, key + "." + i, depth + 1, node));
    return node;
  }
  const first = visit(root, "0", 0);
  return { first, all };
}

export function layout(root: Branch, folded: Set<string>) {
  const positions = new Map<Branch, number>();
  let row = 0;
  function place(node: Branch): number {
    const children = folded.has(node.key) ? [] : node.children.map(place);
    const y = children.length ? (children[0]! + children[children.length - 1]!) / 2 : row++;
    positions.set(node, y);
    return y;
  }
  place(root);
  return {
    positions,
    rows: row,
    columns: 1 + Math.max(...Array.from(positions.keys(), (n) => n.depth)),
  };
}
