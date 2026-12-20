"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { branches, layout, parseReport, type Report, type Branch } from "./report";
import { compareAgents, costChange, price, failed } from "./comparison";
import sample from "./sample.json";
import s from "./map.module.css";

const label = (n: Branch) => n.report.ending.replaceAll("_", " ");
const width = 180,
  pitch = 254,
  rowHeight = 131,
  margin = 26;

// A synthetic rerun removes the retry and moves the error to the review step.
function exampleCandidate(): Report {
  const copy: Report = structuredClone(sample);
  const patch = copy.children.find((n) => n.trajectory_id === "patch")!;
  patch.handoffs = patch.handoffs.filter((h) => h.step_id !== 5);
  const tests = patch.children.find((n) => n.trajectory_id === "tests")!;
  tests.error_steps = [];
  tests.reported_cost_usd = 0.012;
  copy.children.find((n) => n.trajectory_id === "review")!.reported_error = true;
  return copy;
}

type Side = "baseline" | "candidate";
export function AgentMap() {
  const [data, setReport] = useState<Report>(sample);
  const [candidate, setCandidate] = useState<Report | null>(null);
  const [view, setView] = useState<{ side: Side; key?: string; revision: number }>({
    side: "baseline",
    revision: 0,
  });
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);

  function show(side: Side, key?: string) {
    setView((old) => ({ side, key, revision: old.revision + 1 }));
  }

  const baseline = useMemo(() => branches(data), [data]);
  const next = useMemo(() => (candidate ? branches(candidate) : null), [candidate]);
  const { first, all } = view.side === "candidate" && next ? next : baseline;
  const intent = useRef<Side>("baseline");

  function compare(report: Report | null) {
    setCandidate(report);
    show(report ? "candidate" : "baseline");
    setError("");
  }

  function choose(side: Side) {
    intent.current = side;
    input.current?.click();
  }

  // A new file may reuse IDs. Clear the selection and folded branches on every load.
  function replace(data: Report) {
    setReport(data);
    compare(null);
  }

  async function read(file: File) {
    setLoading(true);
    try {
      if (file.size > 1024 * 1024) throw new Error("Choose a report smaller than 1 MiB.");
      const report = parseReport(await file.text());
      if (intent.current === "candidate") compare(report);
      else replace(report);
    } catch (e) {
      setError(
        e instanceof Error && !(e instanceof SyntaxError)
          ? e.message
          : "Choose a valid JSON report.",
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className={s.app}>
      <div className={s.heading}>
        <div>
          <div className={s.kicker}>ATIF / Execution trace</div>
          <h1>Agent map</h1>
        </div>
        <div className={s.actions}>
          {data !== sample && (
            <button disabled={loading} onClick={() => replace(sample)}>
              Reset example
            </button>
          )}
          {data === sample ? (
            !candidate && (
              <button
                className={s.compare}
                onClick={() => compare(exampleCandidate())}
                disabled={loading}
              >
                Compare example
              </button>
            )
          ) : (
            <button className={s.compare} disabled={loading} onClick={() => choose("candidate")}>
              Compare report
            </button>
          )}
          <button className={s.open} disabled={loading} onClick={() => choose("baseline")}>
            <svg
              aria-hidden="true"
              width="17"
              height="17"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
            >
              <path d="M2 12v5h16v-5M10 13V2m-5 5 5-5 5 5" />
            </svg>
            Open report
          </button>
          <input
            hidden
            ref={input}
            type="file"
            accept=".json,application/json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void read(file);
            }}
          />
        </div>
      </div>
      {error && (
        <p className={s.alert} role="alert">
          {error} Current map retained.
        </p>
      )}
      {next && (
        <Comparison
          baseline={baseline}
          candidate={next}
          side={view.side}
          show={show}
          close={() => compare(null)}
        />
      )}
      <Tree
        key={view.revision}
        first={first}
        all={all}
        initial={all.find((node) => node.key === view.key)}
        title={
          (data === sample ? "Synthetic example" : "Local report") + (next ? " / " + view.side : "")
        }
      />
      <details className={s.help}>
        <summary>How to open your own trace</summary>
        <p>
          Run this locally, then open report.json. The file stays in this tab. Up to 1 MiB, 250
          agents and 24 levels below the root.
        </p>
        <code>trajectory agent-report trace.json &gt; report.json</code>
        <p>
          Open a baseline first, then choose Compare report to load a candidate. Open report starts
          over with a new baseline. Both files stay in this tab.
        </p>
        <p>
          The lines show embedded agents. Dashed lines mean no recorded handoff. External references
          are never opened. Endings describe the last turn and do not imply task success.
        </p>
      </details>
    </div>
  );
}

type Run = ReturnType<typeof branches>;

function Comparison({
  baseline,
  candidate,
  side,
  show,
  close,
}: {
  baseline: Run;
  candidate: Run;
  side: Side;
  show: (side: Side, key?: string) => void;
  close: () => void;
}) {
  const changes = useMemo(
    () => compareAgents(baseline.first, candidate.first),
    [baseline, candidate],
  );
  const sides = ["baseline", "candidate"] as const;
  const labels = { baseline: "Baseline", candidate: "Candidate" };
  return (
    <section className={s.comparison} aria-label="Run comparison">
      <div className={s.topline}>
        <h2>Run comparison</h2>
        <span>
          Cost change <b>{costChange(baseline.all, candidate.all)}</b>
        </span>
        <button onClick={close}>Close comparison</button>
      </div>
      <p>
        Baseline → candidate. Only unique agent names under matched parents are paired. Missing
        prices or unresolved links hide the total cost change.
      </p>
      <div className={s.switcher}>
        {sides.map((key) => (
          <button key={key} aria-pressed={side === key} onClick={() => show(key)}>
            {labels[key]}
          </button>
        ))}
      </div>
      <div className={s.changes}>
        {!changes.length && <p>No changes in the compared fields.</p>}
        {changes.map((row, i) => (
          <div className={s.change} key={i}>
            <strong>{row.path}</strong>
            <div>
              {row.changes.map((change) => (
                <span key={change} data-fault={change === "New error"}>
                  {change}
                </span>
              ))}
            </div>
            <div>
              {sides.map(
                (key) =>
                  row[key] && (
                    <button
                      key={key}
                      aria-label={labels[key] + " for " + row.path}
                      onClick={() => show(key, row[key]!.key)}
                    >
                      {labels[key]} ↗
                    </button>
                  ),
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function Tree({ first, all, title, initial }: Run & { title: string; initial?: Branch }) {
  const problems = all.filter(failed);
  const [selected, setSelected] = useState(initial ?? problems[0] ?? first);
  const [folded, setFolded] = useState(new Set<string>());
  const viewport = useRef<HTMLDivElement>(null);
  const { positions, rows, columns } = layout(first, folded);
  const visible = all.filter((node) => positions.has(node));
  const links = all.reduce((sum, node) => sum + node.report.handoffs.length, 0);
  const ranked = [...all].sort(
    (a, b) => (b.report.reported_cost_usd ?? -1) - (a.report.reported_cost_usd ?? -1),
  );
  const total = all.reduce((sum, n) => sum + (n.report.reported_cost_usd ?? 0), 0);
  const partial = all.some((n) => n.report.missing_cost_steps.length > 0);
  const unresolved = all.some((n) => n.report.handoffs.some((h) => h.status !== "embedded"));
  const report = selected.report;
  const trail: Branch[] = [];
  for (let n: Branch | undefined = selected; n; n = n.parent) trail.unshift(n);

  function select(node: Branch) {
    const next = new Set(folded);
    for (let p = node.parent; p; p = p.parent) next.delete(p.key);
    setFolded(next);
    setSelected(node);
  }

  function toggle(node: Branch) {
    const next = new Set(folded);
    if (!next.delete(node.key)) {
      next.add(node.key);
      if (trail.includes(node)) setSelected(node);
    }
    setFolded(next);
  }

  useEffect(() => {
    const area = viewport.current;
    const active = area?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!area || !active) return;
    const reveal = () => {
      const v = area.getBoundingClientRect(),
        a = active.getBoundingClientRect();
      if (a.left < v.left || a.right > v.right)
        area.scrollLeft += (a.left + a.right - v.left - v.right) / 2;
      if (a.top < v.top || a.bottom > v.bottom)
        area.scrollTop += (a.top + a.bottom - v.top - v.bottom) / 2;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(area);
    return () => observer.disconnect();
  }, [selected, folded]);

  return (
    <section className={s.frame} aria-label="Execution trace">
      <div className={s.toolbar}>
        <strong>{title}</strong>
        <span>
          {all.length} {all.length === 1 ? "agent" : "agents"}
        </span>
        <span>
          {links} {links === 1 ? "handoff" : "handoffs"}
        </span>
        <span>
          {price(ranked[0]?.report.reported_cost_usd == null ? null : total)}{" "}
          {partial || unresolved ? "subtotal" : "reported"}
        </span>
        {problems.length > 0 && (
          <button
            onClick={() => select(problems[(problems.indexOf(selected) + 1) % problems.length]!)}
          >
            Find error ({problems.length}) ↗
          </button>
        )}
      </div>
      <div className={s.workspace}>
        <div className={s.graph}>
          <div className={s.legend}>
            <span>Agent tree</span>
            <button onClick={() => setFolded(new Set())} disabled={!folded.size}>
              Expand all
            </button>
          </div>
          <div className={s.scroll} ref={viewport}>
            <div
              className={s.canvas}
              style={{
                width: margin * 2 + (columns - 1) * pitch + width,
                height: rows * rowHeight,
              }}
            >
              <svg width="100%" height="100%" aria-hidden="true">
                {visible.map((n) => {
                  if (!n.parent) return null;
                  const x = n.depth * pitch + margin,
                    y = (positions.get(n)! + 0.5) * rowHeight;
                  const x0 = x - pitch + width,
                    y0 = (positions.get(n.parent)! + 0.5) * rowHeight;
                  return (
                    <g key={n.key} className={trail.includes(n) ? s.route : s.line}>
                      <path
                        d={`M${x0} ${y0} C${x0 + 42} ${y0} ${x - 42} ${y} ${x} ${y}`}
                        strokeDasharray={n.via.length ? undefined : "4 4"}
                      />
                      <circle cx={x - 5} cy={y} r="3" />
                    </g>
                  );
                })}
              </svg>
              {visible.map((n) => (
                <div
                  key={n.key}
                  className={s.node}
                  data-selected={selected === n}
                  data-error={failed(n)}
                  style={{
                    width,
                    left: margin + n.depth * pitch,
                    top: (positions.get(n)! + 0.5) * rowHeight,
                  }}
                >
                  <button
                    type="button"
                    className={s.pick}
                    aria-label={"Inspect " + n.report.agent}
                    aria-pressed={selected === n}
                    onClick={() => select(n)}
                  >
                    <span className={s.kind}>
                      <i aria-hidden="true" />
                      {failed(n) ? "Error" : label(n)}
                    </span>
                    <strong title={n.report.agent}>{n.report.agent}</strong>
                    <span className={s.cost}>
                      {price(n.report.reported_cost_usd)}
                      {n.report.missing_cost_steps.length > 0 && n.report.reported_cost_usd !== null
                        ? " + ?"
                        : ""}
                    </span>
                  </button>
                  {n.children.length > 0 && (
                    <button
                      className={s.fold}
                      aria-label={(folded.has(n.key) ? "Expand " : "Collapse ") + n.report.agent}
                      aria-expanded={!folded.has(n.key)}
                      onClick={() => toggle(n)}
                    >
                      {folded.has(n.key) ? "+" : "−"}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
          <div className={s.trail} aria-label="Selected agent path">
            {trail.map((n, i) => (
              <span key={n.key}>
                {i > 0 && " / "}
                <button onClick={() => select(n)}>{n.report.agent}</button>
              </span>
            ))}
          </div>
        </div>
        <aside className={s.detail} aria-label="Selected agent">
          <div className={s.kicker}>Agent detail</div>
          <h2 aria-live="polite">{report.agent}</h2>
          <div className={s.id}>{report.trajectory_id ?? "No trajectory ID"}</div>
          {failed(selected) && (
            <div className={s.alert}>
              {report.reported_error && <p>Agent reported an error.</p>}
              {report.error_steps.length > 0 && (
                <p>
                  Error at {report.error_steps.length > 1 ? "steps" : "step"}{" "}
                  {report.error_steps.join(", ")}
                </p>
              )}
            </div>
          )}
          <dl>
            <dt>Last turn</dt>
            <dd>{label(selected)}</dd>
            <dt>Reported cost</dt>
            <dd>{price(report.reported_cost_usd)}</dd>
            {selected.parent && (
              <>
                <dt>From parent</dt>
                <dd>
                  {selected.via.length
                    ? (selected.via.length > 1 ? "Steps " : "Step ") + selected.via.join(", ")
                    : "No matching link"}
                </dd>
              </>
            )}
            {report.missing_cost_steps.length > 0 && (
              <>
                <dt>Unpriced steps</dt>
                <dd>{report.missing_cost_steps.join(", ")}</dd>
              </>
            )}
          </dl>
          {report.handoffs.length > 0 && (
            <div className={s.outgoing}>
              <h3>Handoffs</h3>
              {report.handoffs.map((link, i) => {
                const target = selected.children.find(
                  (n) => n.report.trajectory_id === link.trajectory_id,
                );
                return (
                  <div key={i}>
                    Step {link.step_id}{" "}
                    {target ? (
                      <button onClick={() => select(target)}>{target.report.agent} ↗</button>
                    ) : (
                      <span>
                        {link.status} {link.trajectory_id}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <h3>Cost by agent</h3>
          <div className={s.ranking}>
            {ranked.map((n) => (
              <button key={n.key} aria-pressed={selected === n} onClick={() => select(n)}>
                <span>{n.report.agent}</span>
                <span>{price(n.report.reported_cost_usd)}</span>
                <i
                  style={{
                    width: (total ? ((n.report.reported_cost_usd ?? 0) / total) * 100 : 0) + "%",
                  }}
                />
              </button>
            ))}
          </div>
          {partial && <p className={s.note}>Subtotal excludes unpriced steps.</p>}
          {unresolved && (
            <p className={s.note}>Only embedded agents and the root are included in costs.</p>
          )}
        </aside>
      </div>
    </section>
  );
}
