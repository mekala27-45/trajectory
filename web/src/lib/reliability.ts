import type { RunSummary, Verification } from "./types";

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
  | "tests_passed"
  | "tests_total"
  | "verifier_sha256"
  | "status"
  | "premature_termination"
  | "failure_modes"
  | "steps"
>;

type GradedRow = Observation & { verification?: Partial<Verification> | null };

// RunSummary.from_run copies the verifier verdict and counts. Check those
// fields before flattening a hybrid row, even when the two digests match.
function validateVerification(run: GradedRow) {
  const grade = run.verification;
  const flat = run.verifier_sha256;
  if (grade === null) {
    if (run.solved || run.tests_passed !== 0 || run.tests_total !== 0 || flat != null)
      throw new Error("Missing verification conflicts with summary for run " + run.id + ".");
  } else if (grade !== undefined) {
    if (typeof grade !== "object" || Array.isArray(grade))
      throw new Error("Invalid verification for run " + run.id + ".");
    if (
      (grade.passed !== undefined && grade.passed !== run.solved) ||
      (grade.tests_passed !== undefined && grade.tests_passed !== run.tests_passed) ||
      (grade.tests_total !== undefined && grade.tests_total !== run.tests_total)
    )
      throw new Error("Conflicting verification results for run " + run.id + ".");
  }
  const nested = grade?.verifier_sha256;
  if (flat != null && nested != null && flat !== nested)
    throw new Error("Conflicting verifier identities for run " + run.id + ".");
  const digest = flat ?? nested;
  if (digest != null && (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)))
    throw new Error("Invalid verifier identity for run " + run.id + ".");
  return digest;
}

// Both exports include only the fields used by this comparison.
export function observation(run: GradedRow): Observation {
  return {
    id: run.id,
    suite: run.suite,
    backend: run.backend,
    model: run.model,
    task_id: run.task_id,
    seed: run.seed,
    solved: run.solved,
    tests_passed: run.tests_passed,
    tests_total: run.tests_total,
    verifier_sha256: validateVerification(run),
    status: run.status,
    premature_termination: run.premature_termination,
    failure_modes: run.failure_modes,
    steps: run.steps,
  };
}

export interface Panel {
  suite: string;
  backend: string;
  scripted: boolean;
  models: string[];
  trials: Array<{ task: string; seed: number; verifier_sha256?: string }>;
}

export interface Policy extends Omit<Panel, "models"> {
  baseline: string;
  candidate: string;
  minSolvePercent: number;
  maxLosses: number;
  maxErrors: number;
  protectedTasks?: string[];
}

export interface MatrixPolicy extends Omit<Policy, "candidate"> {
  candidates: string[];
}

export function matrixPolicy(panel: Panel, policy: Policy): MatrixPolicy {
  const { candidate, ...limits } = policy;
  if (!panel.models.includes(candidate)) throw new Error("Candidate is outside the panel.");
  return { ...limits, candidates: panel.models.filter((model) => model !== policy.baseline) };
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
    // An unverified run is 0/0 and unsolved. Even a full count cannot override
    // a negative verifier verdict, but a positive verdict needs every test.
    const { tests_passed: passed, tests_total: total } = run;
    if (
      !Number.isSafeInteger(passed) ||
      !Number.isSafeInteger(total) ||
      passed < 0 ||
      total < passed ||
      (run.solved && (total === 0 || passed !== total))
    ) {
      throw new Error("Invalid hidden test counts for run " + run.id + ".");
    }
    validateVerification(run);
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

// Use only the selected baseline as the reference. An unrelated candidate
// with a different verifier must not weaken another candidate's policy.
export function pinBaseline<T extends Policy | MatrixPolicy>(runs: Observation[], policy: T): T {
  const digests = new Map<string, string | null>();
  for (const row of runs) {
    if (
      row.suite !== policy.suite ||
      row.backend !== policy.backend ||
      row.model !== policy.baseline
    )
      continue;
    const k = key(row.task_id, row.seed);
    // A duplicate is ambiguous even when the two digests agree.
    digests.set(k, digests.has(k) ? null : (validateVerification(row) ?? null));
  }
  const trials = policy.trials.map((trial) => {
    const digest = digests.get(key(trial.task, trial.seed));
    if (!digest || trial.verifier_sha256 !== undefined) return trial;
    return { ...trial, verifier_sha256: digest };
  });
  return { ...policy, trials };
}

// Reject typos in optional protections before either scoring or pinning a policy.
const policyFields = new Set([
  "suite",
  "backend",
  "scripted",
  "trials",
  "baseline",
  "candidate",
  "candidates",
  "minSolvePercent",
  "maxLosses",
  "maxErrors",
  "protectedTasks",
]);
const trialFields = new Set(["task", "seed", "verifier_sha256"]);

// Validate and index once, even when every candidate is checked against one baseline.
function prepare(runs: Observation[], policy: Policy | MatrixPolicy) {
  const { suite, backend, baseline, trials, minSolvePercent, maxLosses, maxErrors } = policy;
  if (
    !Array.isArray(trials) ||
    !trials.length ||
    ![minSolvePercent, maxLosses, maxErrors].every((v) => Number.isSafeInteger(v) && v >= 0) ||
    minSolvePercent > 100
  ) {
    throw new Error("Specify a non-empty trial list and integer limits in range.");
  }
  if (
    Object.keys(policy).some((key) => !policyFields.has(key)) ||
    trials.some((trial) => Object.keys(trial).some((key) => !trialFields.has(key)))
  )
    throw new Error("Unexpected policy field. Check the exported policy and trial names.");
  const panel = panelsFor(runs).find(
    (p) => p.suite === suite && p.backend === backend && p.scripted === policy.scripted,
  );
  if (!panel || !panel.models.includes(baseline)) {
    throw new Error("Choose two different agents from one suite, backend and agent type.");
  }
  // A fresh intersection would hide a difficult trial dropped by both agents.
  const expected = new Map<string, string | undefined>();
  for (const trial of trials) {
    const digest = trial.verifier_sha256;
    if (digest !== undefined && (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest))) {
      throw new Error("Invalid verifier identity in policy for " + trial.task + ".");
    }
    expected.set(key(trial.task, trial.seed), digest);
  }
  if (
    expected.size !== trials.length ||
    expected.size !== panel.trials.length ||
    !panel.trials.every((t) => expected.has(key(t.task, t.seed)))
  ) {
    throw new Error("Trial list changed. Review the suite before replacing the policy.");
  }

  const tasks = new Set(panel.trials.map((t) => t.task));
  const { protectedTasks = [] } = policy;
  if (
    !Array.isArray(protectedTasks) ||
    protectedTasks.some((task) => !tasks.has(task)) ||
    new Set(protectedTasks).size !== protectedTasks.length
  ) {
    throw new Error("Choose distinct protected tasks from this panel.");
  }

  const models = new Map<string, Map<string, Observation[]>>();
  for (const row of runs) {
    if (row.suite !== suite || row.backend !== backend || scripted(row.model) !== policy.scripted)
      continue;
    const rows = models.get(row.model) ?? new Map<string, Observation[]>();
    const k = key(row.task_id, row.seed);
    const records = rows.get(k) ?? [];
    records.push(observation(row));
    rows.set(k, records);
    models.set(row.model, rows);
  }
  return { panel, models, expected, protectedTasks: new Set(protectedTasks) };
}

function verifierMatch(a?: Observation, b?: Observation) {
  if (!a || !b) return "unpaired";
  const left = a.verifier_sha256,
    right = b.verifier_sha256;
  if (left == null && right == null) return "unknown";
  if (left == null || right == null) return "one-sided";
  return left === right ? "matched" : "different";
}

function score(index: ReturnType<typeof prepare>, policy: Policy) {
  const { panel, models, protectedTasks } = index;
  const { baseline, candidate, minSolvePercent, maxLosses, maxErrors } = policy;
  const before = models.get(baseline);
  const after = models.get(candidate);
  if (!before || !after || baseline === candidate) {
    throw new Error("Choose two different agents from one suite, backend and agent type.");
  }
  const pairs = panel.trials.map(({ task, seed }) => {
    const k = key(task, seed);
    const left = before.get(k) ?? [],
      right = after.get(k) ?? [];
    const a = left.length === 1 ? left[0] : undefined;
    const b = right.length === 1 ? right[0] : undefined;
    const differentTotals =
      !!a && !!b && a.tests_total > 0 && b.tests_total > 0 && a.tests_total !== b.tests_total;
    const verifier = verifierMatch(a, b);
    const pinned = index.expected.get(k);
    const policyMismatch =
      pinned !== undefined &&
      !!a &&
      !!b &&
      (a.verifier_sha256 !== pinned || b.verifier_sha256 !== pinned);
    const outcome =
      !a ||
      !b ||
      differentTotals ||
      policyMismatch ||
      verifier === "different" ||
      verifier === "one-sided"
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
      differentTotals,
      verifier,
      policyMismatch,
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
  const protectedLosses = pairs.filter(
    (row) => row.outcome === "loss" && protectedTasks.has(row.task),
  ).length;
  const count = paired.length;
  const issues: string[] = [];
  if (pairs.some((p) => !p.baseline || !p.candidate)) issues.push("Missing or repeated trials");
  if (pairs.some((p) => p.differentTotals)) issues.push("Hidden test totals differ");
  if (pairs.some((p) => p.policyMismatch)) issues.push("Verifier does not match saved policy");
  if (pairs.some((p) => p.verifier === "different")) issues.push("Verifier identities differ");
  if (pairs.some((p) => p.verifier === "one-sided"))
    issues.push("Verifier identity missing on one side");
  if (count > 0 && second.solved * 100 < minSolvePercent * count)
    issues.push("Solve rate below target");
  if (protectedLosses > 0) issues.push("Lost a protected task");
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
    protectedLosses,
    gains,
    pairs,
    seedSensitivity: pairs.length === count ? seedSensitivity(pairs) : null,
  };
}

export function compare(runs: Observation[], policy: Policy) {
  if ("candidates" in policy) throw new Error("Use a single candidate or a matrix, never both.");
  return score(prepare(runs, policy), policy);
}

export function compareMatrix(runs: Observation[], policy: MatrixPolicy) {
  if ("candidate" in policy) throw new Error("Use a single candidate or a matrix, never both.");
  const index = prepare(runs, policy);
  const { candidates, ...common } = policy;
  const roster = new Set(index.panel.models.filter((name) => name !== policy.baseline));
  if (
    !Array.isArray(candidates) ||
    !candidates.length ||
    candidates.length !== roster.size ||
    new Set(candidates).size !== candidates.length ||
    !candidates.every((name) => roster.has(name))
  ) {
    throw new Error("Candidate roster changed. Review the agents before replacing the policy.");
  }
  const reports = candidates.map((candidate) => score(index, { ...common, candidate }));
  const passed = reports.every((report) => report.passed);
  return { policy, passed, reports };
}

export type Matrix = ReturnType<typeof compareMatrix>;

type Choice = { seed: number; margin: number; error: boolean };
type TaskChoices = { task: string; choices: Choice[] };

// Count distinct recorded schedules, including different seeds with identical results.
// A task contributes -1, 0 or +1 solves. We only keep the reachable margins.
function countSchedules(tasks: TaskChoices[], excludeErrors: boolean) {
  let ways = new Map([[0, 1n]]);
  for (const { choices } of tasks) {
    const next = new Map<number, bigint>();
    for (const row of choices) {
      if (excludeErrors && row.error) continue;
      for (const [margin, count] of ways) {
        const sum = margin + row.margin;
        next.set(sum, (next.get(sum) ?? 0n) + count);
      }
    }
    ways = next;
    if (!ways.size) break;
  }

  let baseline = 0n;
  let candidate = 0n;
  const ties = ways.get(0) ?? 0n;
  for (const [margin, count] of ways) {
    if (margin < 0) baseline += count;
    if (margin > 0) candidate += count;
  }
  // Decimal strings retain every digit through CLI and browser JSON exports.
  return {
    baseline: String(baseline),
    candidate: String(candidate),
    ties: String(ties),
    total: String(baseline + candidate + ties),
    distribution: [...ways]
      .sort(([a], [b]) => a - b)
      .map(([margin, count]) => ({ margin, count: String(count) })),
  };
}

function seedSensitivity(
  pairs: { task: string; seed: number; baseline?: Observation; candidate?: Observation }[],
) {
  const grouped = new Map<string, Choice[]>();
  for (const { task, seed, baseline, candidate } of pairs) {
    if (!baseline || !candidate) return null;
    const choices = grouped.get(task) ?? [];
    choices.push({
      seed,
      margin: Number(candidate.solved) - Number(baseline.solved),
      error: baseline.status === "error" || candidate.status === "error",
    });
    grouped.set(task, choices);
  }
  const tasks = Array.from(grouped, ([task, choices]) => ({ task, choices }));
  // A common seed must occur on every task. Never narrow the suite to fit one seed.
  const common = new Map<number, { seed: number; margin: number; errors: number }>();
  for (const { seed } of tasks[0]!.choices) common.set(seed, { seed, margin: 0, errors: 0 });
  for (const { choices } of tasks) {
    const index = new Map(choices.map((row) => [row.seed, row]));
    for (const [seed, totals] of common) {
      const row = index.get(seed);
      if (!row) common.delete(seed);
      else {
        totals.margin += row.margin;
        totals.errors += Number(row.error);
      }
    }
  }

  return {
    tasks,
    common: [...common.values()],
    errorPairs: pairs.filter(
      (row) => row.baseline?.status === "error" || row.candidate?.status === "error",
    ).length,
    blockedTasks: tasks.filter((t) => t.choices.every((row) => row.error)).map((t) => t.task),
    all: countSchedules(tasks, false),
    errorFree: countSchedules(tasks, true),
  };
}
