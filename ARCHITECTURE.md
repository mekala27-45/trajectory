# Architecture

## The decision that shapes everything else

Evaluation compute and results storage are separate systems, deliberately.

Running an agent needs a Docker daemon, arbitrary CPU, and the ability to execute
untrusted model-generated shell commands. No free hosting platform will give you those
three things together, and none should. So the runner executes where Docker is available,
which is a laptop or a CI job, produces a results bundle with a content hash over every
run, and pushes it to a small hosted API that stores it in Postgres and serves it to a web
app.

That is not a workaround for a hosting constraint. It is how evaluation infrastructure
wants to be built regardless, because the two halves have opposite requirements:

|                     | Evaluation compute      | Results storage        |
| ------------------- | ----------------------- | ---------------------- |
| Lifetime            | Ephemeral, per run      | Durable, forever       |
| Scaling             | Elastic, bursty         | Flat, read mostly      |
| Trust               | Runs untrusted code     | Runs nothing untrusted |
| Failure consequence | Retry the run           | Lose the results       |
| Cost driver         | CPU minutes and tokens  | Bytes stored           |

Coupling them means either paying for idle evaluation capacity or accepting that your
results disappear when the evaluation box does. Splitting them means a results bundle is a
portable artefact: the same bundle can be produced on a laptop, replayed from a file,
pushed to a service, or committed to a repository as a fixture. This repository does all
four.

```
                        ┌─────────────────────────────────────┐
  LOCAL OR CI           │  RUNNER                             │
  (Docker available)    │                                     │
                        │  task loader                        │
                        │      v                              │
                        │  sandbox manager (Docker SDK)       │
                        │      v                              │
                        │  agent loop (LiteLLM, tool calls)   │
                        │      v                              │
                        │  verifier (hidden tests, post hoc)  │
                        │      v                              │
                        │  scorer (10 trajectory metrics)     │
                        │      v                              │
                        │  failure classifier (rules + judge) │
                        │      v                              │
                        │  results bundle (JSON + manifest)   │
                        └──────────────┬──────────────────────┘
                                       │  HTTPS POST, API key
                                       v
                        ┌─────────────────────────────────────┐
  FLY.IO FREE           │  API (FastAPI)                      │
                        │  ingest, leaderboard, runs,         │
                        │  trajectories, failure modes        │
                        └──────────────┬──────────────────────┘
                                       │
                                       v
                        ┌─────────────────────────────────────┐
  NEON FREE             │  POSTGRES                           │
                        │  tasks, runs, steps, failure hits   │
                        └──────────────┬──────────────────────┘
                                       │
                                       v
                        ┌─────────────────────────────────────┐
  VERCEL OR PAGES       │  WEB (Next.js)                      │
                        │  leaderboard, task detail,          │
                        │  trajectory replay, failure charts  │
                        └─────────────────────────────────────┘
```

```mermaid
flowchart TB
    subgraph runner["Runner: laptop or CI, Docker required"]
        direction TB
        L["task loader<br/>validates definitions"]
        S["sandbox manager<br/>one agent container per run,<br/>a fresh one to verify"]
        A["agent loop<br/>LiteLLM tool calling"]
        V["verifier<br/>hidden tests, post hoc"]
        SC["scorer<br/>ten trajectory metrics"]
        FC["failure classifier<br/>8 rules + 3 judged"]
        B["results bundle<br/>manifest + content hash"]
        L --> S --> A --> V --> SC --> FC --> B
    end

    subgraph hosted["Hosted: read mostly, no untrusted code"]
        direction TB
        API["FastAPI<br/>ingest and read routes"]
        DB[("Postgres<br/>runs, steps, failure hits")]
        API <--> DB
    end

    WEB["Next.js<br/>leaderboard, replay, failure charts"]
    FIX["fixtures/recorded-runs<br/>committed trajectories"]

    B -- "HTTPS POST, bearer token<br/>idempotent on run id" --> API
    B -- "committed as fixtures" --> FIX
    API -- "JSON" --> WEB
    FIX -- "static bundle, no API needed" --> WEB

    style runner fill:#1d2433,stroke:#3f88c5,color:#e6edf3
    style hosted fill:#1d2433,stroke:#57a773,color:#e6edf3
    style WEB fill:#1d2433,stroke:#b07bc0,color:#e6edf3
    style FIX fill:#1d2433,stroke:#c9a227,color:#e6edf3
```

The web app has two data sources and one shape. With `NEXT_PUBLIC_API_URL` set it reads
the live API; without it, the committed fixture bundle. Both serve the identical Pydantic
models for runs, tasks, the leaderboard and failure modes, so those pages read the same from
either. That is what makes the public demo work for a stranger with no key and nothing to
configure, and it is also why the demo does not go dark when the API scales to zero. Three
panels exist only in the static bundle, because the bundle builder computes them: the
intervals over tasks, the mutation report and the judge agreement. On the API path those
sections are left out rather than drawn empty.

## Packages

```
packages/core     trajectory_core    schemas, scoring, taxonomy, judge, aggregation, ATIF
packages/runner   trajectory_runner  sandbox, agent loop, verifier, Harbor export, CLI, upload
packages/api      trajectory_api     the results service
web/                                 the leaderboard and replay viewer
```

`core` holds the contract and every pure function over it. `runner` is the only package
that executes anything. `api` is the only package that talks to a database. Nothing in
`core` imports either of the others, which is what lets a run record be rescored by a
process that has no Docker and no Postgres.

## The property the whole benchmark rests on

The hidden tests are not present in the filesystem while the agent is running.

`verify/` is never in the task image. The image is built from a context holding the
Dockerfile and `workspace/` and nothing else, so no instruction, a `COPY .` included, can
reach the hidden tests or the reference, and validation refuses a Dockerfile that names
them. The tests reach the verification container only after the agent loop has ended. A
test searches the entire container filesystem during the agent phase and asserts the test
file is not there.

An agent that can read the verification tests will read them, and the benchmark is
worthless from the first time that happens quietly. Every other design choice here is
negotiable; this one is not.

## The second property: the grader sees the workspace and nothing else the agent touched

Keeping the tests out of reach stops an agent learning what they check. It does not stop
an agent changing what they see. Three things stand between the two.

The workspace moves before it is graded. When the agent stops, its processes are stopped
and its workspace, alone, is copied into a fresh container from the same clean image, and
the agent's container is removed. Nothing the agent left running and nothing it wrote
outside the workspace is present when the tests run.

The import path is hardened. An interpreter puts the working directory at the front of its
import path, so a file the agent left in the workspace, named after a module the tests
import, would be loaded in its place. Verification runs with `PYTHONSAFEPATH` and
`PYTHONNOUSERSITE`, which remove the implicit directory and the user site from the path, and
output the parser cannot read scores zero rather than falling back to the exit code, which
stops a solution ending the test process early.

The report is checked. A test written fresh for each run, which fails for any correct
runner, is planted among the hidden tests, and a report that claims success with it in the
set is not believed. Failure mode F11 flags that, and a run that left a file by one of a few
known hook names behind. The flags are the tripwire and the isolation, hardening and
counting are the defence. One route is narrowed rather than claimed shut: where a hidden
test imports the solution, the solution runs inside the grader's process, and a report bent
for particular tests would get past the planted one. [docs/grader-audit.md](docs/grader-audit.md)
has the detail.

## Why these dependencies

**LiteLLM.** A harness that can only evaluate one vendor's models is not a harness, it is
a report card. Anthropic, OpenAI, Google and a local Ollama server all arrive through one
call with no branching anywhere else in the codebase. The cost of that is one heavyweight
dependency, imported lazily so an offline run never touches it.

**Pydantic v2 at every boundary.** Trajectory records are the product. A malformed record
discovered three days after an expensive evaluation run is far worse than a validation
error raised at the moment it was written. Unknown fields are rejected rather than dropped,
so a bundle from a newer harness fails loudly on ingest instead of silently losing the
fields this version does not understand.

**Typer with Rich.** The CLI is how an engineer actually uses this, which makes it worth
polishing rather than the last thing built. A good CLI is the difference between a
repository someone clones and one they keep.

**Docker SDK rather than a custom runtime.** Containers are a solved problem. Writing a
sandbox would be a second project with worse isolation.

**SQLModel over Postgres.** JSONB for the parts that are genuinely documents (tool
arguments, workspace manifests, fingerprints), columns for the parts that are queried.
Timestamps are `TIMESTAMP WITH TIME ZONE`, because the default naive type silently drops
the offset and turns a reproducible record into an ambiguous one.

## Storage shape

Run summaries are columns, because every leaderboard and task query filters and sorts on
them. Steps and failure hits are rows, because the trajectory endpoint paginates and the
failures endpoint groups by mode.

Aggregation happens in Python, in `trajectory_core.aggregate`, not in SQL. That is
deliberate and worth defending: the CLI's report and the hosted leaderboard have to produce
identical numbers, and the only way to guarantee that is for both to call the same
function. Two SQL views and one Python implementation agree right up until they do not,
and the failure is a published number nobody can reproduce. At this scale the query cost
is irrelevant. There is a test asserting the served leaderboard matches what the core
aggregation computes, and the seam for moving it into SQL later is one function in
`queries.py`.

## Two sandbox backends

`DockerSandbox` is the production backend. One container for the agent and a fresh one,
from the same image, for verification. Both run non-root, with memory and CPU and PID
ceilings, all capabilities dropped, no-new-privileges, network off unless the task
justifies it in writing, tmpfs for scratch, removed on exit including when the body raises.

`LocalSandbox` runs commands in a temporary directory on the host. It exists because task
authoring should not require a Docker daemon, and because CI for the pure-Python parts
should not need to pull images. It is a convenience with a seatbelt, not an isolation
boundary, and it is honest about that in three ways: it refuses to start without an
explicit environment variable, it blocks commands that reach at obvious host paths, and it
stamps `sandbox_backend=local` on every run it produces.

That stamp is part of a leaderboard row's identity, not a footnote. Local runs form their
own rows and are never averaged together with container runs, because that backend cannot
promise the agent never read the hidden tests: the host filesystem is visible, so the tests
are reachable by absolute path even though the file tools refuse to leave the workspace.
Labelling is the honest option. Hiding them would leave a demo with nothing in it, and
merging them would publish a number nobody could defend.

## Reproducibility

Every run record carries:

- `harness_version` and `schema_version`
- `runner_fingerprint`: OS, release, architecture, Python version, CPU count, Docker
  server version, sandbox backend, whether it was CI
- `image_id`, the content address of the image the run executed in
- `config`: model, temperature, seed, step ceiling, timeouts, output cap, budget
- `initial_workspace` and `final_workspace`, a content hash of every file before and after

`image_id` earns its place. A version tag in a Dockerfile can move under you; a content
address cannot. When a published number shifts, that field is what answers "did the model
change or did the environment" without guessing.

The workspace manifests are there because two failure mode rules need them: path
hallucination compares the paths an agent referenced against the paths that actually
existed, and scope creep compares what changed against what the task said it was about.
Keeping them in the run record rather than in a side file means rescoring a run a month
later needs nothing but the run.

## Crash behaviour

Steps are appended to a JSON lines file and flushed as they complete, before the next model
call. A run that dies at step 38 leaves 38 usable steps on disk. When the run seals, the
partial file is deleted, so a leftover partial file after a suite finishes is a signal that
a run crashed rather than litter: the CLI reports it and the report says how many steps
survived.

Losing an afternoon of provider spend to a process that died with everything in memory is
a self-inflicted wound, and so is a suite that quietly reports eleven tasks because the
twelfth crashed.

## Tracing

`trajectory run --trace`, or `TRAJECTORY_TRACING=1`, exports OpenTelemetry spans for the
whole run. It is off by default. The runner depends on the OpenTelemetry API alone, which
creates spans that record nothing until an SDK is configured, so an untraced run pays for a
few no-op calls and nothing else. The SDK and the OTLP exporter come with the runner's
`tracing` extra, which `--all-extras` installs.

```
run core-12                     trajectory.suite, .jobs, .parallel, .runs, .solved, .usage.*
  task py-failing-suite-01      trajectory.task.id, .model, .seed, .run.id, .run.status, .usage.*
    chat claude-opus-5-5        gen_ai.operation.name, .provider.name, .request.model,
                                .request.temperature, .request.seed, .usage.input_tokens,
                                .usage.output_tokens, .response.finish_reasons, error.type
    execute_tool bash           gen_ai.operation.name, .tool.name, .tool.type,
                                trajectory.step.index, .step.exit_code
    ...
```

The model call and tool spans follow the OpenTelemetry GenAI semantic conventions, so a
backend that understands them shows the calls, tokens and tools without configuration. Three
choices in it are deliberate:

- Token totals on the run and task spans are `trajectory.usage.*`, not `gen_ai.usage.*`. A
  backend that adds up `gen_ai.usage.*` over a trace would otherwise count every token twice.
- A step span is built from the step record when it is flushed, with the duration the
  record holds, rather than timed separately. A trace and a run record cannot disagree
  about a step.
- `gen_ai.request.model` is the name the provider is sent, `claude-opus-5-5` for
  `anthropic/claude-opus-5-5`, because LiteLLM's routing prefix is already in
  `gen_ai.provider.name`. The full identifier is kept as `trajectory.model`.

The exporter is `console`, which writes spans as JSON to stderr so they never mix with the
run table, or `otlp` over http/protobuf, configured by the standard `OTEL_EXPORTER_OTLP_*`
variables and chosen with `--trace-exporter` or `OTEL_TRACES_EXPORTER`. Suite workers carry
the run span's context into their threads; without that, every task of a parallel run would
start a trace of its own. A program that embeds the runner and configures OpenTelemetry
itself gets the same spans in its own pipeline, because the runner only falls back to the
global provider and never replaces it.

## What is deliberately absent

**No user accounts, no OAuth, no sessions.** Reads are public because the point of the
project is that a stranger can look at the results. Writes take a bearer token, which is
enough for a service whose writers are a laptop and a CI job.

**No job queue, no Celery, no Redis.** The CLI with a thread pool is correct at this scale.
The work is almost entirely waiting on a container or an HTTP call, threads keep the shared
spend ledger honest with no inter-process plumbing, and a queue would be infrastructure
that exists to look serious.

**No caching layer.** The reads are cheap and the data changes when someone runs an
evaluation.

**No second API machine.** One machine means the in-process rate limiter is correct rather
than approximately correct.

Each of those is a thing that could be added in an afternoon if a real constraint appeared.
None of them has one yet.
