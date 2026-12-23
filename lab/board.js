// The exported file uses the embedded snapshot. The loopback UI loads a fresh one on refresh.
const ui = (id) => document.getElementById(id);
const { pin, review } = engine({ compare, panelsFor });
const embedded = JSON.parse(ui("snapshot").textContent);
const data = embedded ?? await fetch("/api/snapshot").then((r) => r.json());
const exps = data.experiments;
const find = (key) => exps.find((e) => e.name === key);
const models = (exp) => [...new Set(exp.rows.map((r) => r.model))].sort();
const short = (model) => model.split("/").pop();
const countOf = (s) => BigInt(s).toLocaleString("en-US");
const lead = (n) => n === 0 ? "Tie" : (n > 0 ? "Candidate" : "Baseline") + " +" + Math.abs(n);
const verdict = (r) => !r ? "Missing" : (r.solved ? "Solved" : "Unsolved") + (r.status === "error" ? " · error" : "");
const outcomes = { retained: "Both solved", gain: "Gained", loss: "Lost", unsolved: "Neither", unpaired: "Unpaired" };
const colors = { retained: "#4856bc", gain: "#008b69", loss: "#c44938", unsolved: "#abb7ce", unpaired: "#bd7715" };
let result, tab = "review";
let picks = new Map();

function node(tag, text = "", cls = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  el.className = cls;
  return el;
}
function tr(parent, values) {
  const row = node("tr");
  for (const v of values) {
    const td = node("td");
    td.append(v instanceof Node ? v : String(v));
    row.append(td);
  }
  parent.append(row);
}
function download(name, payload) {
  const link = node("a");
  link.download = name + ".json";
  link.href = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type:"application/json" }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}
function showTab(next) {
  tab = next;
  for (const button of document.querySelectorAll("[data-tab]")) {
    const area = button.dataset.tab;
    button.setAttribute("aria-pressed", String(next === area));
    ui(area).hidden = area !== next || (!result && area !== "log");
    button.onclick = () => showTab(area);
  }
}
function selectSide(id, title, exp, model) {
  const card = node("section", "", "side card");
  card.append(node("b", title));
  const names = node("select"), agents = node("select"), info = node("span", "", "hint");
  const release = node("label", "Experiment"), agent = node("label", "Model");
  names.id = id; agents.id = id + "Model";
  release.append(names); agent.append(agents);
  card.append(release, agent, info);
  ui("selectors").append(card);
  for (const entry of exps) names.add(new Option(entry.name, entry.name));
  names.value = exp.name;
  function fill(preferred) {
    const current = find(names.value);
    agents.replaceChildren();
    const list = models(current);
    for (const m of list) agents.add(new Option(m, m));
    if (list.includes(preferred)) agents.value = preferred;
    info.textContent = [current.rows[0].suite, current.rows[0].backend, current.contract, current.digest.slice(0, 10)].join(" · ") +
      " · Panel: " + current.rows.filter((r) => r.solved).length + "/" + current.rows.length +
      " solved, " + current.rows.filter((r) => r.status === "error").length + " errors";
  }
  fill(model);
  names.onchange = () => { fill(agents.value); update(); };
  agents.onchange = () => update();
}
function choose(a, left, b, right, protectedTasks = []) {
  ui("selectors").replaceChildren();
  selectSide("base", "Baseline", a, left);
  selectSide("next", "Candidate", b, right);
  update(true, protectedTasks);
}
function detail(pair) {
  const pane = ui("detail");
  pane.replaceChildren(node("h3", pair.task + " · Seed " + pair.seed + (pair.sameId ? " · Same run ID" : "")));
  if (pair.differentTotals) pane.append(node("p", "Hidden test totals differ."));
  if (pair.verifier === "different") pane.append(node("p", "Verifier identities differ."));
  if (pair.verifier === "one-sided") pane.append(node("p", "Verifier identity missing on one side."));
  const grid = node("div", "", "grid");
  for (const [label, r] of [["Baseline", pair.baseline], ["Candidate", pair.candidate]]) {
    const col = node("div");
    col.append(node("p", label + " · " + verdict(r)));
    if (r) {
      col.append(node("code", r.id), node("p", r.tests_passed + " / " + r.tests_total + " hidden tests passed"), node("p", r.steps + " steps · " + r.status +
        (r.premature_termination ? " · early termination" : "")),
        node("p", r.failure_modes.length ? "Flags · " + r.failure_modes.join(", ") : "No flags"));
    }
    grid.append(col);
  }
  pane.append(grid);
}
function trials() {
  const filter = ui("filter").value;
  const search = ui("query").value.trim().toLowerCase();
  const rows = result.pairs.filter((p) => p.task.toLowerCase().includes(search) &&
    (filter === "all" || filter === p.outcome || (filter === "changed" && !p.sameId && p.outcome !== "unpaired") ||
     (filter === "error" && [p.baseline,p.candidate].some((r) => r?.status === "error"))));
  ui("trials").replaceChildren();
  ui("detail").textContent = "No matching trials.";
  for (const pair of rows) {
    const button = node("button", pair.task);
    button.onclick = () => detail(pair);
    const status = node("strong", outcomes[pair.outcome], pair.outcome);
    tr(ui("trials"), [button, pair.seed, verdict(pair.baseline), verdict(pair.candidate), status]);
  }
  if (rows.length) detail(rows.find((p) => p.outcome === "loss") ?? rows.find((p) => p.outcome === "gain") ?? rows[0]);
}
function metrics() {
  const { first, second, count, gains, losses, issues, passed, sharedIds, pairedSharedIds, pairs } = result;
  ui("metrics").replaceChildren();
  for (const [title, value, note] of [
    ["Baseline solved", first.solved + " / " + count, first.errors + " recorded errors"],
    ["Candidate solved", second.solved + " / " + count, second.errors + " recorded errors"],
    ["Lost solves", losses, "Baseline alone solved"],
    ["New solves", gains, "Candidate alone solved"],
  ]) {
    const cell = node("div", "", "metric");
    cell.append(node("small", title), node("strong", value), node("span", note));
    ui("metrics").append(cell);
  }
  const band = node("div", "", "band"), legend = node("div", "", "row");
  for (const [id, title] of Object.entries(outcomes)) {
    const n = pairs.filter((p) => p.outcome === id).length;
    if (!n) continue;
    const part = node("span");
    part.style.background = colors[id];
    part.style.flex = String(n);
    part.title = title + " · " + n;
    band.append(part);
    legend.append(node("strong", title + " " + n, id));
  }
  ui("outcomes").replaceChildren(band, legend);
  const excluded = sharedIds - pairedSharedIds;
  ui("reuse").textContent = count + " paired · " + pairedSharedIds + " same IDs · " +
    (count - pairedSharedIds) + " different IDs" +
    (excluded ? " · " + excluded + (excluded === 1 ? " ID" : " IDs") + " reused outside paired trials" : "");
  ui("interpretation").textContent = !result.seedSensitivity ?
    "Missing or incompatible trials block the decision. Solve counts use matched trials only." :
    result.policy.baseline === result.policy.candidate ?
    "Same model across two imports. Check repeated records and interrupted runs before attributing a change to model quality." :
    "A gain on another task cannot cancel a lost solve. Inspect the matched seed and run status before attributing a regression.";
  ui("status").className = "pill " + (passed ? "pass" : "hold");
  ui("status").textContent = passed ? "Pass" : "Hold";
  ui("issues").textContent = passed ? "All selected limits met." : issues.join(" · ");
}
function histogram() {
  const stats = result.seedSensitivity[ui("errorMode").value];
  ui("hist").replaceChildren();
  ui("sums").textContent = countOf(stats.total) + " selections · Baseline leads " + countOf(stats.baseline) +
    " · Ties " + countOf(stats.ties) + " · Candidate leads " + countOf(stats.candidate);
  const peak = stats.distribution.reduce((n,r) => BigInt(r.count) > n ? BigInt(r.count) : n, 0n);
  for (const { margin, count } of stats.distribution) {
    const line = node("div", "", "histline"), track = node("div", "", "track"), fill = node("i");
    fill.style.width = Number(BigInt(count)*10000n/peak)/100 + "%";
    fill.style.background = margin < 0 ? "#4856bc" : margin > 0 ? "#008b69" : "#919fb9";
    track.append(fill);
    line.append(node("span", (margin > 0 ? "+" : "") + margin), track, node("strong", countOf(count)));
    ui("hist").append(line);
  }
}
function seeds() {
  const s = result.seedSensitivity;
  ui("choiceRows").replaceChildren();
  ui("common").replaceChildren();
  ui("hist").replaceChildren();
  ui("sums").textContent = "";
  ui("liveLead").textContent = "";
  ui("errorMode").disabled = !s;
  const note = ui("coverage");
  note.className = "notice warn";
  if (!s) {
    note.textContent = "Seed analysis needs a complete set of pairs with compatible test totals and verifier identities.";
    return;
  }
  if (!s.errorPairs) note.className = "notice";
  note.textContent = s.errorPairs + " pairs with errors. " +
    (s.blockedTasks.length ? "No error-free selection covers every task. Blocked on " +
      s.blockedTasks.join(", ") + "." : "At least one error-free selection covers the entire suite.");
  histogram();
  for (const row of s.common) {
    const button = node("button", "Seed " + row.seed + " · " + lead(row.margin));
    button.setAttribute("aria-pressed", String(s.tasks.every((t) => (picks.get(t.task) ?? t.choices[0].seed) === row.seed)));
    button.onclick = () => { picks = new Map(s.tasks.map((t) => [t.task, row.seed])); seeds(); };
    ui("common").append(button);
  }
  if (!s.common.length) ui("common").textContent = "No single seed covers the whole suite.";
  let margin = 0, errors = 0;
  for (const t of s.tasks) {
    const select = node("select");
    select.setAttribute("aria-label", "Seed for " + t.task);
    for (const c of t.choices) select.add(new Option(String(c.seed), String(c.seed)));
    const c = t.choices.find((choice) => choice.seed === picks.get(t.task)) ?? t.choices[0];
    select.value = String(c.seed);
    select.onchange = () => { picks.set(t.task, Number(select.value)); seeds(); };
    margin += c.margin;
    errors += Number(c.error);
    tr(ui("choiceRows"), [t.task, select, lead(c.margin) + (c.error ? " · error" : "")]);
  }
  ui("liveLead").textContent = "Selected seeds · " + lead(margin) + " · " + errors + " pairs with errors";
}
function update(reset = true, restored) {
  try {
    const a = find(ui("base").value), b = find(ui("next").value);
    const limits = ["min","loss","err"].map((k) => ui(k).valueAsNumber);
    const policy = pin(a, ui("baseModel").value, ui("nextModel").value, ...limits);
    const protectedList = ui("protected");
    const tasks = [...new Set(policy.trials.map((t) => t.task))];
    if (reset) {
      const selected = restored ?? Array.from(protectedList.selectedOptions, (o) => o.value);
      protectedList.replaceChildren(...tasks.map((task) => new Option(task, task, false, selected.includes(task))));
    }
    policy.protectedTasks = Array.from(protectedList.selectedOptions, (o) => o.value);
    result = review(a, b, policy);
    ui("problem").hidden = true;
    if (reset) {
      picks.clear();
      ui("errorMode").value = ui("filter").value = "all";
      ui("query").value = "";
    }
    metrics();
    trials();
    seeds();
  } catch (e) {
    result = null;
    ui("problem").textContent = e.message;
    ui("problem").hidden = false;
  }
  ui("pin").disabled = ui("export").disabled = !result;
  showTab(tab);
}
function log() {
  const filter = ui("model-filter");
  filter.replaceChildren(new Option("All models", ""));
  for (const model of new Set(data.history.map((r) => r.model))) filter.add(new Option(short(model), model));
  filter.onchange = () => {
    ui("history").replaceChildren();
    for (const r of data.history) {
      if (filter.value && filter.value !== r.model) continue;
      tr(ui("history"), [r.name, r.model, r.solved + " / " + r.trials, r.errors, r.contract]);
    }
  };
  filter.onchange();
  if (!data.decisions.length) ui("audit").textContent = "No checks recorded.";
  for (const d of data.decisions) {
    const p = d.policy, a = find(p.reference), b = find(d.target);
    const item = node("div", "", "spread block");
    const button = node("button", "Restore #" + d.id);
    const text = "#" + d.id + " · " + (d.passed ? "Pass" : "Hold") + " · " + p.reference + " / " +
      short(p.baseline) + " → " + d.target + " / " + short(p.candidate);
    item.append(node("p", text), button);
    button.onclick = () => {
      if (a?.digest !== p.referenceDigest || b?.digest !== d.digest) {
        ui("problem").hidden = false;
        ui("problem").textContent = "Saved import identifiers no longer match.";
        return;
      }
      [ui("min").value,ui("loss").value,ui("err").value] = [p.minSolvePercent,p.maxLosses,p.maxErrors];
      tab = "review";
      choose(a,p.baseline,b,p.candidate,p.protectedTasks ?? []);
      window.scrollTo(0,0);
    };
    ui("audit").append(item);
  }
}
ui("source").textContent = (embedded ? "Offline snapshot" : "Local registry") + " · " + exps.length +
  " imports · " + data.history.reduce((n,r) => n+r.trials,0) + " run records";
ui("provenance").textContent = "Snapshot through " + (exps.at(-1)?.created ?? "empty registry") +
  ". Import time is separate from evaluation time. A matching contract label is supplied by the operator.";
ui("query").oninput = ui("filter").onchange = trials;
ui("errorMode").onchange = histogram;
ui("pin").onclick = () => download("release-policy",result.policy);
ui("export").onclick = () => download("release-review",result);
ui("swap").onclick = () => choose(find(ui("next").value),ui("nextModel").value,find(ui("base").value),ui("baseModel").value,Array.from(ui("protected").selectedOptions, (o) => o.value));
ui("protected").onchange = () => update(false);
for (const id of ["min","loss","err"]) {
  const field = ui(id);
  field.required = true;
  field.max ||= String(Number.MAX_SAFE_INTEGER);
  field.oninput = () => {
    const invalid = ["min","loss","err"].some((k) => !ui(k).validity.valid);
    ui("pin").disabled = ui("export").disabled = invalid;
    if (invalid) {
      ui("status").textContent = "Invalid";
      ui("status").className = "pill hold";
      ui("issues").textContent = "Enter a whole number within the allowed range.";
    } else update(false);
  };
  field.onchange = () => {
    if (!field.validity.valid) {
      field.value = field.defaultValue;
      field.oninput();
    }
  };
}
log();
if (exps.length) {
  const a = exps.at(-2) ?? exps[0], b = exps.at(-1);
  const left = models(a)[0], list = models(b);
  choose(a,left,b,a === b ? list[1] ?? left : list.includes(left) ? left : list[0]);
} else {
  ui("problem").hidden = false;
  ui("problem").textContent = "Import a panel with the CLI to start comparing runs.";
  ui("swap").disabled = ui("export").disabled = true;
  showTab("log");
}
