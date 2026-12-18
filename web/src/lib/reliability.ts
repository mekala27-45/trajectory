import type { RunSummary } from "./types";

// Keep this module free of runtime dependencies. The static app and the Node CLI
// use the same decision, including the checks for incomplete input.
export type Observation = Pick<
  RunSummary,
  | "id"
  | "suite"
  | "backend"
  | "model"
  | "task_id"
  | "seed"
  | "solved"
  | "status"
  | "premature_termination"
  | "failure_modes"
  | "steps"
>;

export interface Panel {
  suite: string;
  backend: string;
  scripted: boolean;
  models: string[];
  trials: Array<{ task: string; seed: number }>;
}

export interface Policy extends Omit<Panel, "models"> {
  baseline: string;
  candidate: string;
  minSolvePercent: number;
  maxLosses: number;
  maxErrors: number;
}

const key = (task: string, seed: number) => JSON.stringify([task, seed]);
const scripted = (model: string) => model.startsWith("stub:");
const statuses = new Set(["completed", "max_steps", "timeout", "budget_exceeded", "error"]);
const identifier = (value: unknown) => typeof value === "string" && value.trim().length > 0;

export function panelsFor(runs: Observation[]): Panel[] {
  const groups = new Map<string, Observation[]>();
  const ids = new Set<string>();
  for (const run of runs) {
    if (
      !run ||
      ![run.task_id, run.id, run.suite, run.model].every(identifier) ||
      !["docker", "local"].includes(run.backend) ||
      !Number.isSafeInteger(run.seed) ||
      typeof run.solved !== "boolean" ||
      !statuses.has(run.status) ||
      !Number.isSafeInteger(run.steps) ||
      run.steps < 0 ||
      typeof run.premature_termination !== "boolean" ||
      !Array.isArray(run.failure_modes) ||
      !run.failure_modes.every(identifier)
    ) {
      throw new Error("Expected scored run summaries from runs.json.");
    }
    if (ids.has(run.id)) throw new Error("Duplicate run ID: " + run.id);
    ids.add(run.id);
    const group = JSON.stringify([run.suite, run.backend, scripted(run.model)]);
    const bucket = groups.get(group) ?? [];
    bucket.push(run);
    groups.set(group, bucket);
  }

  const panels = Array.from(groups.values(), (rows) => {
    const { suite, backend, model } = rows[0]!;
    const trials = new Map(
      rows.map((row) => [key(row.task_id, row.seed), { task: row.task_id, seed: row.seed }]),
    );
    return {
      suite,
      backend,
      scripted: scripted(model),
      models: [...new Set(rows.map((r) => r.model))].sort(),
      trials: [...trials.values()].sort((a, b) =>
        a.task < b.task ? -1 : a.task > b.task ? 1 : a.seed - b.seed,
      ),
    };
  });
  return panels.sort(
    (a, b) => Number(a.scripted) - Number(b.scripted) || b.trials.length - a.trials.length,
  );
}

export function defaultPolicy(panel: Panel): Policy {
  if (panel.models.length < 2) throw new Error("Select a panel with at least two agents.");
  return {
    suite: panel.suite,
    backend: panel.backend,
    scripted: panel.scripted,
    trials: panel.trials,
    baseline: panel.models[0]!,
    candidate: panel.models[1]!,
    minSolvePercent: 75,
    maxLosses: 0,
    maxErrors: 0,
  };
}

export function compare(runs: Observation[], policy: Policy) {
  const {
    suite,
    backend,
    scripted: stub,
    baseline,
    candidate,
    trials,
    minSolvePercent,
    maxLosses,
    maxErrors,
  } = policy;
  if (
    !Array.isArray(trials) ||
    !trials.length ||
    ![minSolvePercent, maxLosses, maxErrors].every((v) => Number.isSafeInteger(v) && v >= 0) ||
    minSolvePercent > 100
  ) {
    throw new Error("Specify a non-empty trial list and integer limits in range.");
  }
  const panel = panelsFor(runs).find(
    (p) => p.suite === suite && p.backend === backend && p.scripted === stub,
  );
  if (
    !panel ||
    baseline === candidate ||
    ![baseline, candidate].every((m) => panel.models.includes(m))
  ) {
    throw new Error("Choose two different agents from one suite, backend and agent type.");
  }

  // Pin the trial list in the exported policy. If both sides drop the same
  // difficult trial on a subsequent run, a fresh intersection would hide it.
  const expected = new Set(trials.map((t) => key(t.task, t.seed)));
  if (
    expected.size !== trials.length ||
    expected.size !== panel.trials.length ||
    !panel.trials.every((t) => expected.has(key(t.task, t.seed)))
  ) {
    throw new Error("Trial list changed. Review the suite before replacing the policy.");
  }
  function index(model: string) {
    const rows = new Map<string, Observation[]>();
    for (const row of runs) {
      if (row.model !== model || row.suite !== suite || row.backend !== backend) continue;
      const k = key(row.task_id, row.seed);
      const records = rows.get(k) ?? [];
      records.push(row);
      rows.set(k, records);
    }
    return rows;
  }
  const before = index(baseline);
  const after = index(candidate);
  const pairs = panel.trials.map(({ task, seed }) => {
    const k = key(task, seed);
    const left = before.get(k) ?? [],
      right = after.get(k) ?? [];
    const a = left.length === 1 ? left[0] : undefined;
    const b = right.length === 1 ? right[0] : undefined;
    const outcome =
      !a || !b
        ? "unpaired"
        : a.solved
          ? b.solved
            ? "retained"
            : "loss"
          : b.solved
            ? "gain"
            : "unsolved";
    return {
      task,
      seed,
      outcome,
      baseline: a,
      candidate: b,
      baselineCount: left.length,
      candidateCount: right.length,
    };
  });
  const paired = pairs.filter((row) => row.outcome !== "unpaired");
  const stats = (side: "baseline" | "candidate") => ({
    solved: paired.filter((row) => row[side]!.solved).length,
    errors: paired.filter((row) => row[side]!.status === "error").length,
    early: paired.filter((row) => row[side]!.premature_termination).length,
    flaggedPasses: paired.filter((row) => row[side]!.solved && row[side]!.failure_modes.length > 0)
      .length,
  });
  const first = stats("baseline"),
    second = stats("candidate");
  const losses = pairs.filter((row) => row.outcome === "loss").length;
  const gains = pairs.filter((row) => row.outcome === "gain").length;
  const count = paired.length;
  const issues: string[] = [];
  if (count !== pairs.length) issues.push("Missing or repeated trials");
  if (count > 0 && second.solved * 100 < minSolvePercent * count)
    issues.push("Solve rate below target");
  if (losses > maxLosses) issues.push("Too many lost solves");
  if (second.errors > maxErrors) issues.push("Too many candidate errors");
  return {
    policy,
    passed: issues.length === 0,
    issues,
    count,
    first,
    second,
    losses,
    gains,
    pairs,
  };
}
