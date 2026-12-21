import {
  compare,
  compareMatrix,
  type Policy,
  type MatrixPolicy,
  type Observation,
} from "../../lib/reliability";

export const limit = 5 * 1024 * 1024;

function decode(text: string, label: string) {
  if (text.length > limit) throw new Error(label + " exceeds the 5 MiB limit.");
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(label + " is not valid JSON.");
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

// A policy file describes the reviewed trial list. Never derive a new policy
// from the replacement results, even when both agents used identical tests.
export function replay(policyText: string, runText: string) {
  const policy = decode(policyText, "Policy");
  const rows = decode(runText, "Results");
  if (!record(policy) || !Array.isArray(policy.trials) || !policy.trials.every(record))
    throw new Error("Choose a pair or matrix policy exported from Reliability.");
  if (!Array.isArray(rows) || !rows.length || !rows.every(record))
    throw new Error("Choose a nonempty array of run summaries from runs.json.");
  if (
    policy.trials.length > 500 ||
    rows.length > 10000 ||
    (Array.isArray(policy.candidates) && policy.candidates.length > 12)
  )
    throw new Error("Use the CLI for more than 500 trials, 12 candidates or 10,000 summaries.");
  // Reject typos in optional fields that could otherwise remove a protection.
  const fields = new Set([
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
  if (
    Object.keys(policy).some((key) => !fields.has(key)) ||
    policy.trials.some((t: object) =>
      Object.keys(t).some((key) => !["task", "seed", "verifier_sha256"].includes(key)),
    )
  )
    throw new Error("Unexpected policy field. Check the exported policy and trial names.");
  // The shared scorer checks row types, contradictory evidence and the complete
  // roster. Only the projected fields from the report reach the display.
  const saved = policy as unknown as Policy | MatrixPolicy;
  const summaries = rows as unknown as Observation[];
  return "candidates" in saved ? compareMatrix(summaries, saved) : compare(summaries, saved);
}

export type Replay = ReturnType<typeof replay>;
export type Example = "original" | "changed" | "missing";

export function example(mode: Example): Replay {
  const original = "a".repeat(64);
  const current = mode === "original" ? original : mode === "missing" ? null : "b".repeat(64);
  const policy: Policy = {
    suite: "example",
    backend: "docker",
    scripted: true,
    baseline: "stub:baseline",
    candidate: "stub:candidate",
    minSolvePercent: 100,
    maxLosses: 0,
    maxErrors: 0,
    trials: [
      { task: "filter-rows", seed: 7, verifier_sha256: original },
      { task: "sort-events", seed: 7, verifier_sha256: "c".repeat(64) },
    ],
  };
  const rows = policy.trials.flatMap(({ task, seed, verifier_sha256 }) =>
    [policy.baseline, policy.candidate].map(
      (model): Observation => ({
        id: model + "/" + task,
        model,
        task_id: task,
        seed,
        suite: policy.suite,
        backend: "docker",
        solved: true,
        tests_passed: 3,
        tests_total: 3,
        steps: 2,
        status: "completed",
        failure_modes: [],
        premature_termination: false,
        verifier_sha256: task === "filter-rows" ? current : verifier_sha256,
      }),
    ),
  );
  return compare(rows, policy);
}
