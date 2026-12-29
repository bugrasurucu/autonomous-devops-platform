# Architecture

How Orbitron is put together, what each part may do, and where the boundaries are. [Getting started](getting-started.md) covers setup, and [The pipeline](pipeline.md) what each stage does.

## Components

```mermaid
flowchart TB
    accTitle: Components of Orbitron and how they connect
    WEB["Web console"] -->|"REST, Socket.IO"| API["API process<br/>pipeline, agents, watcher"]
    PROM["Prometheus"] -->|"/api/metrics"| API
    API --> DB[("PostgreSQL<br/>Redis, optional")]
    API -->|"token, a short list of calls"| RUN["Runner<br/>the only Docker socket"]
    RUN --> JOBS["Scan jobs and released apps"]
    API --> EXT["Git hosts, model providers,<br/>notification channels"]
```

| Component | Responsibility | Must not |
|-----------|----------------|----------|
| Web console | Shows runs, incidents, costs and settings; sends user actions | Hold secrets. It only has the user's session token |
| API | Auth, tenancy, the pipeline, agents, incidents, billing, notifications | Touch Docker. It has no socket and no Docker CLI |
| Migrate step | Applies the database migrations, then exits; the API starts only after it succeeds | Stay running. The API image has no Prisma CLI |
| Runner | Builds and runs released apps, runs scan and provisioning jobs, fills the provider mirror | Accept images, mounts or flags from callers |
| Job containers | One tool run each, then removed | Keep state, see environment variables, or reach the network (except providers from the mirror) |
| PostgreSQL | All state | |
| Redis | Shared rate-limit counters across API replicas | Be required. The API falls back to memory |

The pipeline and the watcher run inside the API process. That is why the Helm chart runs one API replica with the `Recreate` strategy: two replicas would both pick up the same run.

## A deployment, step by step

```mermaid
---
config:
  sequence:
    actorMargin: 20
    width: 100
    mirrorActors: false
---
sequenceDiagram
    accTitle: A deployment from request to running app
    participant U as Person
    participant A as API
    participant G as Git host
    participant R as Runner
    participant M as Model
    U->>A: start a deployment
    A->>G: read the repository
    A->>A: write the bundle
    A->>R: scan
    A->>A: price, check budget
    A-->>M: review (optional)
    A-->>U: production waits
    U->>A: approve
    A->>R: provision (LocalStack)
    A->>R: build, run, probe
    A-->>U: running at host:port
```

- **The bundle is written once** and stored on the deployment. Scans, the plan, the pull request and the console read the same files.
- **Each stage records its checks**: whether the tool ran, whether it passed, a summary, findings and the tool's raw output. A stage's verdict comes from those checks, never from text.
- **Blocking failures stop the run**: invalid IaC, Hadolint errors, a cost above the budget, a failed build or probe. Checkov findings are shown to the approver.
- **One run per deployment at a time.** A restart of the API marks runs that were in progress as interrupted, so nothing stays "running" forever.
- **Events** (`deploy.*`, `incident.*`, `activity.new`) go to an in-process event bus. The gateway forwards them to the user's room, and notification channels subscribe to the ones they asked for.

## Agents

Five agents own the stages. They are definitions, not separate services:

| Agent | Stages | Tools in a run |
|-------|--------|----------------|
| Analyst | Analyze | `repo.analyze`, `bundle.show` |
| Infrastructure | Generate, Provision | `bundle.show`, `scan.validate`, `iac.plan` |
| Delivery | Validate and scan | `bundle.show`, `scan.validate`, `scan.checkov`, `scan.hadolint` |
| Cost | Cost and budget | `cost.estimate`, `cost.compare`, `bundle.show` |
| Reliability | Build, run and probe; incidents | `release.status`, `release.logs`, `release.restart`, `incidents.list` |

The checks in each stage run whether or not a model is configured. With a model, the stage's agent reads the real results and writes a short review (little reasoning, 45-second limit). A run started from the Agents page is a tool loop: the model asks for a tool, the tool runs, the model sees the output, up to eight steps. Tools are scoped to the user's own deployments; an agent cannot see another account's data.

`backend/src/llm/llm.ts` is one client for Gemini, Claude, OpenAI and Ollama over plain HTTPS. It sends only the settings each model accepts: current Claude and OpenAI models get no sampling temperature, Gemini 3 gets a thinking level instead of a temperature, and reasoning depth is set with an effort level where the provider has one. An empty answer or a refusal is an error, never an empty review. Token use is taken from the provider's response; Gemini reports its thinking apart from the answer, and both are counted, as Google bills both.

A provider that is overloaded, rate limited for a moment or drops the connection is tried again, at most three attempts, after one and then three seconds or the wait the provider asks for. Retries stay inside the call's deadline, and a request to wait longer than ten seconds, which means a spent quota, ends the call at once. A review that still gets no answer, because the model timed out or stayed overloaded, is handed to the provider's quickest model in the time left (Gemini 3.5 Flash-Lite, Claude Haiku 5.5, GPT-5.6 Luna). The review then names that model and why, and the tokens are recorded against it.

## Self-healing

```mermaid
stateDiagram-v2
    accTitle: How the watcher recovers a release
    [*] --> Healthy
    Healthy --> Suspect: probe fails
    Suspect --> Healthy: probe passes
    Suspect --> Incident: second failure in a row
    Incident --> Restarted: restart
    Incident --> MoreMemory: killed for memory
    Restarted --> Resolved: probe passes
    MoreMemory --> Resolved: probe passes
    Restarted --> RolledBack: still failing
    MoreMemory --> RolledBack: still failing
    RolledBack --> Resolved: probe passes
    RolledBack --> Open: still failing
    Resolved --> Healthy
```

Every action and its result is written to the incident's remediation log, including the ones that did not help. Incidents from Alertmanager and from the Prometheus signal rules are not acted on automatically. They close when the source reports them resolved or a person resolves them; when one is linked to a deployment, a person can restart or roll it back from the incident.

## Trust boundaries

| Boundary | Control |
|----------|---------|
| Browser to API | JWT on every route except health, metrics (optional token), auth, the Stripe webhook and the Alertmanager webhook (HMAC token in the path). Strict CORS and socket origin lists |
| API to runner | Bearer token, a fixed list of operations, input validated on both sides |
| Runner to Docker | Fixed images and flags; jobs without capabilities, privileges, environment or network |
| API to the internet | User-supplied addresses must be public `https`, checked after DNS resolution; redirects are not followed |
| Data at rest | Model keys, Git tokens, 2FA secrets and the variables of released apps encrypted with AES-256-GCM. Audit metadata redacts secret-looking fields |
| Tenancy | Every query filters by the signed-in user; integration tests check it against a real database |

## Data model

| Table | Holds |
|-------|-------|
| `users`, `organizations`, `organization_members` | Accounts, plan, encrypted credentials |
| `deployments` | Target, status, stage results, the stored bundle, cost report, release address |
| `deployment_variables` | The names and encrypted values of an app's environment variables |
| `incidents` | Source, severity, the linked deployment, the remediation log |
| `agent_configs`, `agent_executions`, `token_usage` | Per-user agent settings, agent runs with every step, token accounting |
| `api_keys` | Encrypted model keys a user added |
| `notification_channels` | Encrypted channel settings and the events each channel wants |
| `activities`, `audit_logs` | The activity feed and the audit trail |

Migrations live in `backend/prisma/migrations`. The `migrate` image applies them with `prisma migrate deploy` before the API starts: as a one-off service in Docker Compose, as an init container in the Helm chart. The API image carries only the generated client, which talks to PostgreSQL through node-postgres. CI fails when the schema and the migrations disagree.

## Deliberate limits

- **No apply to Google Cloud or Azure accounts from Orbitron yet.** The generated GitHub Actions workflow does it from your repository with OIDC. For [AWS](aws-accounts.md) the runner can do it with short-lived credentials and an approval, but that has not been run against AWS itself.
- **Kubernetes releases go to one cluster**, the one the runner was given, with a port-forward in front of each app rather than an ingress, so the same probes and watcher cover both kinds of release.
- **One API replica.** Moving runs to a queue would allow more; at the current scale one process is simpler and correct.

Why the design ended up this way, and what was removed, is in the [design notes](design-notes.md).
