# Architecture

How Orbitron is put together, what each part may do, and where the boundaries are. The [README](../README.md) covers setup and the feature list.

## Components

```mermaid
flowchart TB
    subgraph browser["Browser"]
        WEB["Web console<br/>Next.js 16, React 19"]
    end
    subgraph core["API process (NestJS 11, Node.js 24)"]
        HTTP["REST controllers"]
        PIPE["Pipeline service"]
        AG["Agent runtime"]
        WATCH["Release watcher"]
        SIG["Signal poller"]
        NOTE["Notifications"]
        GW["Socket.IO gateway"]
    end
    DB[("PostgreSQL 16")]
    RD[("Redis, optional")]
    RUN["Runner"]
    DOCKER["Docker engine"]
    WEB -->|"/api, /socket.io"| HTTP
    WEB <-->|"live events"| GW
    HTTP --> PIPE --> AG
    PIPE --> RUN
    WATCH --> RUN
    RUN --> DOCKER
    core --> DB
    HTTP -.->|"rate limits"| RD
    AG -.-> LLM["Model providers"]
    PIPE --> GIT["Git hosts"]
    NOTE --> OUT["Slack, webhooks, SMTP, PagerDuty"]
    SIG --> PROM["Prometheus"]
```

| Component | Responsibility | Must not |
|-----------|----------------|----------|
| Web console | Shows runs, incidents, costs and settings; sends user actions | Hold secrets. It only has the user's session token |
| API | Auth, tenancy, the pipeline, agents, incidents, billing, notifications | Touch Docker. It has no socket and no Docker CLI |
| Runner | Builds and runs released apps, runs scan and provisioning jobs, fills the provider mirror | Accept images, mounts or flags from callers |
| Job containers | One tool run each, then removed | Keep state, see environment variables, or reach the network (except providers from the mirror) |
| PostgreSQL | All state | |
| Redis | Shared rate-limit counters across API replicas | Be required. The API falls back to memory |

The pipeline and the watcher run inside the API process. That is why the Helm chart runs one API replica with the `Recreate` strategy: two replicas would both pick up the same run.

## A deployment, step by step

```mermaid
sequenceDiagram
    participant U as Person
    participant A as API
    participant G as Git host
    participant R as Runner
    participant M as Model
    U->>A: POST /api/deployments
    A->>G: read manifests and files at the default branch
    A->>A: generate and store the bundle
    A->>R: /v1/scan (validate, checkov, hadolint)
    A->>A: price the architecture, compare with the budget
    A-->>M: optional review of each stage's results
    A-->>U: production: waiting for approval
    U->>A: POST /api/deployments/:id/approve
    A->>R: /v1/provision (LocalStack, when enabled)
    A->>R: /v1/release (build at the analyzed commit, run, probe)
    A-->>U: running at http://host:port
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

`backend/src/llm/llm.ts` is one client for Gemini, Claude, OpenAI and Ollama over plain HTTPS. It sends only the settings each model accepts: current Claude and OpenAI models get no sampling temperature, Gemini 3 gets a thinking level instead of a temperature, and reasoning depth is set with an effort level where the provider has one. An empty answer or a refusal is an error, never an empty review. Token use is taken from the provider's response.

## Self-healing

```mermaid
stateDiagram-v2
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
| Data at rest | Model keys, Git tokens and 2FA secrets encrypted with AES-256-GCM. Audit metadata redacts secret-looking fields |
| Tenancy | Every query filters by the signed-in user; integration tests check it against a real database |

## Data model

| Table | Holds |
|-------|-------|
| `users`, `organizations`, `organization_members` | Accounts, plan, encrypted credentials |
| `deployments` | Target, status, stage results, the stored bundle, cost report, release address |
| `incidents` | Source, severity, the linked deployment, the remediation log |
| `agent_configs`, `agent_executions`, `token_usage` | Per-user agent settings, agent runs with every step, token accounting |
| `api_keys` | Encrypted model keys a user added |
| `notification_channels` | Encrypted channel settings and the events each channel wants |
| `activities`, `audit_logs` | The activity feed and the audit trail |

Migrations live in `backend/prisma/migrations` and are applied with `prisma migrate deploy`. CI fails when the schema and the migrations disagree.

## Deliberate limits

- **No apply to real cloud accounts from Orbitron yet.** The generated GitHub Actions workflow does it from your repository with OIDC. Doing it from the runner needs short-lived credentials injected per job, behind the same approval.
- **Releases run on Docker**, not Kubernetes, even though the bundle includes manifests.
- **One API replica.** Moving runs to a queue would allow more; at the current scale one process is simpler and correct.

Why the design ended up this way, and what was removed, is in [plan.md](plan.md).
