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
    for (const [panel] of [panelsFor(base.rows), panelsFor(next.rows)]) {
      if (panel.suite !== policy.suite || panel.backend !== policy.backend ||
          panel.scripted !== policy.scripted) throw new Error("Panel mismatch");
      if (JSON.stringify(panel.trials) !== JSON.stringify(policy.trials))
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
    const result = compare([...tag(baseline, left), ...tag(candidate, right)],
      { ...release, baseline: left, candidate: right });
    const pairs = result.pairs.map((row) => {
      const a = original.get(row.baseline?.id);
      const b = original.get(row.candidate?.id);
      return { ...row, baseline: a, candidate: b, sameId: Boolean(a && b && a.id === b.id) };
    });
    return {
      ...result, policy, pairs, experiment: next.name, digest: next.digest,
      sharedIds: pairs.filter((p) => p.sameId).length,
    };
  }
  return { pin, review };
}
