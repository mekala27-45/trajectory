"use client";

import { useRef, useState } from "react";
import { example, replay, limit, type Replay, type Example } from "./replay";

const control =
  "cursor-pointer rounded-md border border-line-strong px-3 py-2 text-sm hover:bg-hover disabled:cursor-default disabled:opacity-50";
const modes = [
  ["original", "Original tests"],
  ["changed", "Change both verifiers"],
  ["missing", "Remove both identities"],
] as const;

async function read(file: File) {
  if (file.size > limit) throw new Error("Each file must be 5 MiB or smaller.");
  return file.text();
}

function Verdict({ passed }: { passed: boolean }) {
  return (
    <strong
      className={
        "rounded px-2 py-1 font-mono text-xs uppercase " +
        (passed ? "bg-ok-bg text-ok" : "bg-warn-bg text-warn")
      }
    >
      {passed ? "Pass" : "Hold"}
    </strong>
  );
}

function Evidence({ result }: { result: Replay }) {
  const reports = "reports" in result ? result.reports : [result];
  const trials = result.policy.trials;
  const pins = new Map(trials.map((t) => [JSON.stringify([t.task, t.seed]), t.verifier_sha256]));
  const pinned = trials.filter((t) => t.verifier_sha256).length;
  return (
    <section aria-label="Replay decision" className="min-w-0 [overflow-wrap:anywhere]">
      <div role="status" className="flex flex-wrap items-center gap-3">
        <Verdict passed={result.passed} />
        <strong>
          {reports.filter((r) => r.passed).length} of {reports.length} candidates passed
        </strong>
        <span className="font-mono text-xs text-muted">
          {pinned} of {trials.length} trials pinned
        </span>
      </div>
      {pinned < trials.length && (
        <p className="mt-2 text-sm text-muted">
          Unpinned trials cannot detect a shared change to the hidden tests.
        </p>
      )}
      <div className="mt-3 max-h-[28rem] overflow-y-auto">
        {reports.map((r) => (
          <div className="border-t py-3" key={r.policy.candidate}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-sm">
                {r.policy.baseline} → {r.policy.candidate}
              </span>
              {reports.length > 1 && <Verdict passed={r.passed} />}
            </div>
            <p className="mt-1 text-sm text-muted">
              {r.count} of {r.pairs.length} paired · {r.second.solved} solved · {r.losses} lost ·{" "}
              {r.second.errors} errors
            </p>
            {r.issues.length > 0 && (
              <p className="my-2 text-sm text-warn">{r.issues.join(" · ")}</p>
            )}
            {r.pairs
              .filter(
                (p) =>
                  p.outcome === "unpaired" ||
                  p.outcome === "loss" ||
                  p.candidate?.status === "error",
              )
              .map((p) => {
                const key = JSON.stringify([p.task, p.seed]);
                const saved = pins.get(key);
                const missing = (count: number) =>
                  count === 0 ? "No run" : count > 1 ? count + " runs" : "Unknown";
                const reason = p.policyMismatch
                  ? "Pin mismatch"
                  : p.outcome === "unpaired"
                    ? "Excluded"
                    : p.outcome === "loss"
                      ? "Lost solve"
                      : "Candidate error";
                return (
                  <details key={key} className="mt-2 rounded-md border bg-sunken p-3 text-sm">
                    <summary className="cursor-pointer">
                      {p.task} · seed {p.seed} · {reason}
                    </summary>
                    <dl className="mt-3 grid gap-2 sm:grid-cols-3">
                      {(
                        [
                          ["Saved verifier", saved ?? "No pin"],
                          ["Baseline", p.baseline?.verifier_sha256 ?? missing(p.baselineCount)],
                          ["Candidate", p.candidate?.verifier_sha256 ?? missing(p.candidateCount)],
                        ] as const
                      ).map(([label, value]) => (
                        <div key={label} className="min-w-0">
                          <dt className="text-muted">{label}</dt>
                          <dd className="break-all font-mono text-xs">{value}</dd>
                        </div>
                      ))}
                    </dl>
                    <p className="mt-2 text-xs text-muted">
                      {p.baseline &&
                        "Baseline " +
                          p.baseline.tests_passed +
                          "/" +
                          p.baseline.tests_total +
                          " tests passed. "}
                      {p.candidate &&
                        "Candidate " +
                          p.candidate.tests_passed +
                          "/" +
                          p.candidate.tests_total +
                          " tests passed."}
                    </p>
                  </details>
                );
              })}
          </div>
        ))}
      </div>
    </section>
  );
}

function ReplayPanel() {
  const [mode, setMode] = useState<Example | null>("changed");
  const [files, setFiles] = useState<{ policy?: File; runs?: File }>({});
  const [result, setResult] = useState<Replay | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  function invalidate() {
    version.current++;
    setError("");
    setResult(null);
    setBusy(false);
  }
  async function check() {
    if (!files.policy || !files.runs) return;
    invalidate();
    const request = version.current;
    setBusy(true);
    try {
      const [p, r] = await Promise.all([read(files.policy), read(files.runs)]);
      if (request === version.current) setResult(replay(p, r));
    } catch (e) {
      if (request === version.current)
        setError(
          e instanceof Error && !(e instanceof TypeError)
            ? e.message.slice(0, 300)
            : "Check the policy and run summary fields.",
        );
    } finally {
      if (request === version.current) setBusy(false);
    }
  }
  const active = mode ? example(mode) : result;
  return (
    <div className="grid min-w-0 gap-5 border-t p-4 lg:grid-cols-[minmax(16rem,1fr)_minmax(0,2fr)]">
      <div className="min-w-0 space-y-3">
        {mode ? (
          <>
            <p className="text-sm text-muted">
              Synthetic example. Both agents pass every test. Change the verifier for one task to
              see why the release can still be held.
            </p>
            <div className="flex flex-wrap gap-2">
              {modes.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={control + " aria-pressed:bg-accent-bg aria-pressed:border-accent"}
                  aria-pressed={value === mode}
                  onClick={() => setMode(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="cursor-pointer text-sm font-semibold underline underline-offset-4"
              onClick={() => setMode(null)}
            >
              Use my files
            </button>
          </>
        ) : (
          <>
            <p className="text-sm text-muted">
              Choose two JSON files up to 5 MiB each. Both stay in this tab. Changing a file clears
              the decision.
            </p>
            {(["policy", "runs"] as const).map((field) => (
              <label key={field} className="block text-sm">
                {field === "policy" ? "Saved policy" : "Run summaries"}
                <input
                  type="file"
                  accept=".json,application/json"
                  className="mt-1 block w-full min-w-0 text-xs file:mr-2 file:cursor-pointer file:rounded file:border file:p-2"
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    invalidate();
                    setFiles({ ...files, [field]: file });
                  }}
                />
              </label>
            ))}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || !files.policy || !files.runs}
                className={control + " bg-accent-bg"}
                onClick={check}
              >
                {busy ? "Reading…" : "Check policy"}
              </button>
              <button
                type="button"
                className={control}
                onClick={() => {
                  invalidate();
                  setFiles({});
                  setMode("changed");
                }}
              >
                Clear and show example
              </button>
            </div>
          </>
        )}
      </div>
      <div className="min-w-0 rounded-lg border bg-page p-4">
        {active ? (
          <Evidence result={active} />
        ) : error ? (
          <p role="alert" className="break-words text-sm text-bad">
            {error}
          </p>
        ) : (
          <p className="text-sm text-muted">
            Use an exported pair or matrix policy and a new runs.json from the same suite. The
            recorded limits and verifier identities stay fixed.
          </p>
        )}
      </div>
    </div>
  );
}

export function PolicyReplay() {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="mb-5 min-w-0 rounded-xl border bg-raised"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer px-4 py-3 font-semibold">Replay a saved policy</summary>
      {open && <ReplayPanel />}
    </details>
  );
}
