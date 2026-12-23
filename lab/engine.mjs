// Pure functions shared by the service, exported HTML and CI. The caller supplies
// the same scorer used by the existing Reliability page.
export function engine({ compare, panelsFor }) {
  function select(exp, model) {
    const selected = exp.rows.filter((r) => r.model === model);
    if (!selected.length) throw new Error("Model absent from " + exp.name);
    return selected;
  }

  function pin(base, baseline, candidate, minSolvePercent = 75, maxLosses = 0, maxErrors = 0) {
    select(base, baseline);
    if (typeof candidate !== "string" || !candidate.trim()) throw new Error("Missing candidate");
    const limits = [minSolvePercent, maxLosses, maxErrors];
    if (!limits.every((x) => Number.isSafeInteger(x) && x >= 0) || minSolvePercent > 100)
      throw new Error("Invalid policy limits");
    const [panel] = panelsFor(base.rows);
    return {
      version: 1, reference: base.name, referenceDigest: base.digest, contract: base.contract,
      suite: panel.suite, backend: panel.backend, scripted: panel.scripted,
      baseline, candidate, trials: panel.trials, minSolvePercent, maxLosses, maxErrors,
    };
  }

  function review(base, next, policy) {
    if (!base || !next) throw new Error("Unknown experiment");
    // Validate the archive binding here. Pass only the release policy to the scorer.
    const { version, reference, referenceDigest, contract, ...release } = policy;
    if (version !== 1 || reference !== base.name || referenceDigest !== base.digest)
      throw new Error("Baseline differs from the pinned import");
    if (base.contract !== next.contract || base.contract !== contract)
      throw new Error("Evaluation contracts differ");
    const baseline = select(base, policy.baseline);
    const candidate = select(next, policy.candidate);
    if (base.name === next.name && policy.baseline === policy.candidate)
      throw new Error("Choose two different models or experiments");
    // A version 1 archive pins a set of task/seed pairs, independent of JSON order.
    if (!Array.isArray(policy.trials) || policy.trials.some((trial) =>
      !trial || Object.keys(trial).some((field) => field !== "task" && field !== "seed")))
      throw new Error("Expected a list of task and seed pairs.");
    const key = (task, seed) => JSON.stringify([task, seed]);
    const expected = new Set(policy.trials.map(({ task, seed }) => key(task, seed)));
    for (const [panel] of [panelsFor(base.rows), panelsFor(next.rows)]) {
      if (panel.suite !== policy.suite || panel.backend !== policy.backend ||
          panel.scripted !== policy.scripted) throw new Error("Panel mismatch");
      if (expected.size !== policy.trials.length || panel.trials.length !== expected.size ||
          panel.trials.some(({ task, seed }) => !expected.has(key(task, seed))))
        throw new Error("Trial list changed. Review the evaluation before replacing the policy.");
    }
    // A model and even an ID can occur in both imports. Namespace each side
    // while pairing, then restore the actual observations for the audit record.
    const prefix = policy.scripted ? "stub:" : "";
    const left = prefix + "before", right = prefix + "after";
    const original = new Map();
    function tag(rows, model) {
      return rows.map((row) => {
        const id = JSON.stringify([model, row.id]);
        original.set(id, row);
        return { ...row, id, model };
      });
    }
    // The scorer derives its panel from observed rows. For trials missing on both
    // sides, keep one real run under a separate model so neither side gets credit.
    const selected = [...tag(baseline, left), ...tag(candidate, right)];
    for (const row of selected) expected.delete(key(row.task_id, row.seed));
    const other = [];
    for (const row of base.rows) {
      if (!expected.size) break;
      if (expected.delete(key(row.task_id, row.seed))) other.push(row);
    }
    const result = compare(selected.concat(tag(other, prefix + "other")),
      { ...release, baseline: left, candidate: right });
    const pairs = result.pairs.map((row) => {
      const a = original.get(row.baseline?.id);
      const b = original.get(row.candidate?.id);
      return { ...row, baseline: a, candidate: b, sameId: Boolean(a && b && a.id === b.id) };
    });
    // Keep the historical ID count for auditing. A reused ID alone cannot
    // make incompatible test counts or verifiers a comparable pair.
    const shared = pairs.filter((p) => p.sameId);
    return {
      ...result, policy, pairs, experiment: next.name, digest: next.digest,
      sharedIds: shared.length,
      pairedSharedIds: shared.filter((p) => p.outcome !== "unpaired").length,
    };
  }
  return { pin, review };
}
