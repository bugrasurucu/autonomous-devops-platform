# Orbitron

[![CI](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/ci.yml)
[![CD](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/cd.yml/badge.svg)](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/cd.yml)
[![CodeQL](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/codeql.yml/badge.svg)](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/codeql.yml)

Infrastructure agents that show their work.

Point Orbitron at a Git repository. It reads the code, writes a Dockerfile, OpenTofu for AWS, Google Cloud or Azure (or Kubernetes manifests) and a GitHub Actions workflow, scans and prices them with real tools, waits for a person before production, then builds and runs the app and keeps it answering.

Every result says whether it ran. `REAL` is a tool's own output. `NOT RUN` means the tool was not available and nothing was filled in. `HELD` waits for a person. Prices are `LIVE` from a public price list or an `ESTIMATE`.

## The pipeline

Each deployment runs these stages in order. Each stage belongs to one agent; the checks run whether or not a model is configured, and with a model the agent also reviews the results.

| Stage | Agent | What runs | Stops the run when |
|-------|-------|-----------|--------------------|
| Analyze | Analyst | Reads the repository through the GitHub, GitLab or Bitbucket API: runtime, framework, port, package manager, databases, existing Dockerfile | The repository cannot be read. No stack is invented |
| Generate | Infrastructure | Writes the bundle once and stores it with the deployment: Dockerfile (only if the repo has none), `.dockerignore`, OpenTofu or manifests, a GitHub Actions workflow | |
| Validate and scan | Delivery | `tofu validate`, Checkov and Hadolint as throw-away container jobs on the runner | IaC is invalid or Hadolint reports an error. Checkov findings are listed for the approver |
| Cost and budget | Cost | Prices the generated architecture (live AWS and Azure prices when enabled) | The monthly estimate is above the budget |
| Approval | a person | Production waits here. Staging and development go straight through | Someone rejects it |
| Provision | Infrastructure | `tofu apply` against LocalStack when enabled, otherwise `NOT RUN` | Apply fails |
| Build, run and probe | Reliability | The runner downloads the repository at the analyzed commit, builds the image, runs it with limits and probes it over HTTP | The build fails or the app does not answer |

Scans, the plan, the pull request and the dashboard all read the same stored bundle. A failed stage is recorded as failed, and a server restart marks an interrupted run as such.

**After the release** a watcher probes every running app (every 30 seconds by default). Two failed checks in a row open an incident; it restarts the container, raises the memory limit after an out-of-memory kill, then rolls back to the last healthy image. The incident closes only when the app answers again, and every attempt is recorded as it happened.

## What is real

| Capability | Status | Notes |
|------------|--------|-------|
| Accounts, JWT, TOTP 2FA, rate limits, audit log | Real | bcrypt, 2FA with recovery codes, signed OAuth `state`. Audit entries never contain passwords, tokens or keys |
| Repository analysis | Real | GitHub, GitLab and Bitbucket, private repos through your GitHub connection |
| `tofu validate`, Checkov, Hadolint | Real with the runner | Jobs with no network (validate uses a read-only provider mirror), dropped capabilities, read-only root |
| Build, run, probe, restart, rollback | Real with the runner | Needs a Docker host. Apps get ports 4500 to 4899 |
| Release watcher and incidents | Real | Plus an Alertmanager webhook and optional Prometheus rules |
| `tofu plan` and `apply` | Real against LocalStack | Opt in on the API and on the runner. `apply` and `destroy` need approval on both |
| AWS and Azure prices | Real when `LIVE_PRICING` is set | Public price lists, no account. Cached for 24 hours |
| Google Cloud and Kubernetes prices | Estimate | A fixed price model, labelled as such |
| Agent reviews and tool runs | Real with a model key | Gemini, Claude, OpenAI or a local Ollama model. Token use comes from the provider's response |
| Notifications | Real | Slack, webhook, email and PagerDuty (with matching resolve) |
| Plans and billing | Real with Stripe | Without Stripe, plan changes are local and allowed outside production |
| Apply to real cloud accounts | Planned | The generated workflow does this from your own repository with OIDC; Orbitron itself does not yet |

## Architecture

```mermaid
flowchart LR
    UI["Web console<br/>Next.js 16"] -->|"REST, Socket.IO"| API["API<br/>NestJS 11"]
    API --> DB[("PostgreSQL")]
    API -.-> RD[("Redis, optional")]
    API -->|"token, short list of calls"| RUN["Runner<br/>only holder of the Docker socket"]
    RUN --> JOB["Throw-away jobs<br/>tofu, checkov, hadolint"]
    RUN --> APP["Your app<br/>orbitron-live-*"]
    API --> GIT["GitHub, GitLab, Bitbucket"]
    API -.-> LLM["Gemini, Claude, OpenAI, Ollama"]
    AM["Alertmanager"] -->|webhook| API
    PROM["Prometheus"] -->|"/api/metrics"| API
```

| Part | Where | Notes |
|------|-------|-------|
| API | `backend/` | NestJS 11, Prisma 6, PostgreSQL 16, Socket.IO, Node.js 24 |
| Pipeline | `backend/src/pipeline` | Stages, bundle generators (`bundle/`), release service and watcher |
| Agents | `backend/src/agents`, `backend/src/llm` | Five agents with their own tools, a tool loop with a step limit, and one client for four model providers |
| Web console | `frontend/` | Next.js 16 App Router, React 19, live updates over one socket |
| Runner | `runner/` | A small HTTP service with an allow-list of Docker operations. No dependencies |
| Job image | `scanner/` | OpenTofu, Checkov and Hadolint |
| Packaging | `docker-compose*.yml`, `charts/orbitron`, `nginx/` | Images are published to GHCR by `cd.yml` |

More detail: [docs/architecture.md](docs/architecture.md).

## Quick start

You need Docker. Node.js 24 is needed only for development outside containers.

```bash
cp .env.example .env
# set JWT_SECRET and ENCRYPTION_KEY: openssl rand -hex 32
docker compose up --build -d
```

Open http://localhost:3000, create an account and choose **New deployment**. Without the runner the pipeline analyzes, generates and prices, and marks the scans and the release `NOT RUN`.

To build, scan and run for real, start the runner too:

```bash
export RUNNER_TOKEN=$(openssl rand -hex 24) RUNNER_URL=http://runner:4600
docker compose --profile live up -d --build
```

| Service | Address |
|---------|---------|
| Web console | http://localhost:3000 |
| API | http://localhost:3001/api |
| Prometheus | http://localhost:9090 |
| Grafana | http://localhost:3002 |

Released apps appear at `http://RELEASE_PUBLIC_HOST:<port>`. A step-by-step walk-through is in [docs/getting-started.md](docs/getting-started.md).

### Development

```bash
npm install && npm install --prefix backend && npm install --prefix frontend
docker compose up -d postgres redis
cp .env.example backend/.env
npm run db:migrate
npm run dev            # API on :3001 with reload, web console on :3000
```

## Configuration

Everything is in [`.env.example`](.env.example) with a comment per setting. The ones that matter first:

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | PostgreSQL connection string |
| `JWT_SECRET`, `ENCRYPTION_KEY` | At least 32 random characters each. The API refuses to start in production without them. `ENCRYPTION_KEY` encrypts stored model keys, GitHub tokens and 2FA secrets |
| `FRONTEND_URL` | Allowed origins for CORS and the socket, comma-separated |
| `RUNNER_URL`, `RUNNER_TOKEN` | The runner. Without it, builds and scans are `NOT RUN` |
| `RELEASE_PUBLIC_HOST`, `RELEASE_BIND` | Where people open released apps, and which host address they are published on |
| `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OLLAMA_BASE_URL` | Model providers. Users can add their own keys in Settings |
| `LIVE_PRICING` | `aws`, `azure` or `aws,azure` |
| `PROVISION_MODE`, `RUNNER_PROVISION` | Both `localstack` to run `tofu apply` against LocalStack |
| `METRICS_TOKEN` | Bearer token for `/api/metrics`. Leave empty only on a private network |
| `ALLOW_PRIVATE_URLS` | Keep `false`. It stops webhooks and model URLs from pointing into your own network |
| `STRIPE_*`, `SMTP_*`, `GITHUB_*` | Billing, email and GitHub sign-in, all optional |

## The runner

The API has no Docker socket and no Docker CLI. Only the runner mounts `/var/run/docker.sock`, and it accepts a short list of token-protected calls: release, restart, update limits, stop, remove, inspect, logs, scan, provision and mirror refresh. Callers cannot choose images, mounts or flags. The socket is still root-equivalent on that host, so treat the runner's host accordingly.

**Scan and provision jobs** run one tool in one container, with the files streamed in on stdin:

- non-root user (uid 10001), read-only root filesystem, memory-backed work directory
- all capabilities dropped, `no-new-privileges`, at most 256 processes
- 1 GB of memory (3 GB for `validate` and provisioning), 2 CPUs, a timeout, and a kill when the caller disconnects
- no network for Checkov and Hadolint. `validate` and provisioning install providers from a read-only mirror that only the runner fills, from its own `MIRROR_PROVIDERS` list
- inputs are checked twice: no absolute or `..` paths, at most 50 files, 256 KB each, 4 MB in total

**Released apps** run as `orbitron-live-<id>` with a memory and CPU limit, 512 processes, `no-new-privileges`, several capabilities dropped and log rotation.

## Provisioning with LocalStack

```bash
export RUNNER_PROVISION=localstack PROVISION_MODE=localstack     # both are off by default
docker compose --profile live --profile localstack up -d --build
```

The runner, not the API, fixes the endpoint, the network, the dummy credentials and a provider override, so a plan can only reach the emulator. State lives in one volume per deployment, `plan` reads it (real drift), and only one job per deployment runs at a time. LocalStack Community does not emulate every service; RDS and parts of ECS are paid features there.

## Incidents

Incidents come from three places:

- **The release watcher**, for apps Orbitron runs (see the pipeline above).
- **Alertmanager.** The Incidents page shows a private webhook address for your account. A firing alert opens an incident named after its `alertname`; the matching resolved alert closes it. Put `deploy_id` in the alert labels to link it to a deployment.

  ```yaml
  receivers:
    - name: orbitron
      webhook_configs:
        - url: https://orbitron.example.com/api/incidents/hooks/alertmanager/<your token>
          send_resolved: true
  ```

- **Prometheus rules on the API itself** with `SIGNALS_ENABLED=true`: target down, CPU, memory and event-loop lag, each after `SIGNAL_CONSECUTIVE` checks in breach. Missing data never opens an incident.

## Notifications

Channels are set up in Settings and receive the events you pick: `incident.created`, `incident.resolved`, `deploy.failed`, `deploy.success`, `deploy.approval`.

| Channel | Notes |
|---------|-------|
| Slack | An incoming webhook, which must start with `https://hooks.slack.com/` |
| Webhook | A public `https` address. JSON with the event, title, text, severity and ids |
| Email | Through SMTP. Without `SMTP_HOST` the message is only logged |
| PagerDuty | Events API v2. A resolved incident resolves the alert it opened |

Addresses are checked when saved and again before each send, private and link-local addresses are refused, and redirects are not followed. The destination is shown masked after it is saved.

## Agents and models

| Agent | Tools |
|-------|-------|
| Analyst | `repo.analyze`, `bundle.show` |
| Infrastructure | `bundle.show`, `scan.validate`, `iac.plan` |
| Delivery | `bundle.show`, `scan.validate`, `scan.checkov`, `scan.hadolint` |
| Cost | `cost.estimate`, `cost.compare`, `bundle.show` |
| Reliability | `release.status`, `release.logs`, `release.restart`, `incidents.list` |

Each agent can be given a model, extra instructions, or be switched off on the Agents page. A review is short, asks the model for little reasoning and gives up after 45 seconds, so a slow provider never holds a deployment. Agent runs from the Agents page call real tools in a loop of at most eight steps, and every step is shown live.

## What the generated bundle contains

| Target | Infrastructure |
|--------|----------------|
| AWS | VPC with public and private subnets, NAT, Application Load Balancer, ECS Fargate, ECR with a lifecycle policy, RDS PostgreSQL when the app needs it, KMS, flow logs, CloudWatch logs |
| Google Cloud | Cloud Run, Artifact Registry, Cloud SQL for PostgreSQL when needed, a dedicated service account |
| Azure | Container Apps, Container Registry, PostgreSQL flexible server in a private network when needed, managed identity, Log Analytics |
| Kubernetes | Namespace, ServiceAccount, Deployment, Service, HorizontalPodAutoscaler, PodDisruptionBudget, NetworkPolicy |

The GitHub Actions workflow signs in to the cloud with OIDC (no stored keys), pins every action to a commit, builds with an SBOM, scans the image with Trivy and runs `tofu plan` and `apply` with state in your own bucket. Setting up the cloud side: [docs/cloud-setup/keyless-oidc-guide.md](docs/cloud-setup/keyless-oidc-guide.md).

## Pricing

With `LIVE_PRICING=aws,azure` the AWS lines (Fargate ARM, RDS PostgreSQL with gp3, Application Load Balancer) and the Azure lines (Container Apps, PostgreSQL B1ms, Container Registry Basic) come from each cloud's public price list, region `PRICING_REGION` and `AZURE_PRICING_REGION`. Everything else uses a fixed model and says so. NAT, data transfer and public IPv4 are not included, so a real bill is higher.

| Plan | Price | Deployments a month | Agent tokens a month |
|------|-------|---------------------|----------------------|
| Free | $0 | 10 | 250,000 |
| Starter | $9 | 50 | 1,000,000 |
| Pro | $29 | Unlimited | 3,000,000 |
| Enterprise | Custom | Unlimited | 20,000,000 |

## Security model

| Area | Control |
|------|---------|
| Secrets | Required and at least 32 characters in production. Stored keys and tokens are encrypted with AES-256-GCM and never returned |
| Tenancy | Every query is scoped to the signed-in user; the integration tests check this against a real database |
| Outbound calls | Webhook, Slack and Ollama addresses must be public `https` (Ollama may use `http`), checked against private, loopback, link-local and metadata ranges after DNS resolution |
| Inbound webhooks | Alertmanager addresses carry an HMAC token per account; Stripe webhooks are verified against the raw body |
| Audit log | Records who did what and whether it worked. Request bodies are redacted: anything that looks like a password, token, key or code is replaced |
| Account deletion | Stops and removes the user's released containers and images, then deletes the data |
| Transport | Helmet headers with a strict content policy, CORS and socket origin allow-lists |
| Supply chain | CodeQL, Dependabot, SBOM and provenance on every published image, keyless Sigstore signatures |

Report vulnerabilities privately; see [SECURITY.md](SECURITY.md).

## Running Orbitron for others

**One host with Docker Compose.** `docker-compose.prod.yml` puts nginx in front of the web console and the API, keeps PostgreSQL and Redis off the host network, refuses to start without the required secrets, and hides `/api/metrics` from the public side. Put TLS in front of nginx.

**Kubernetes with Helm.** The chart in [`charts/orbitron`](charts/orbitron) installs the API (one replica: the pipeline and the watcher run in that process) and the web console, with an optional ingress and network policies. Bring PostgreSQL and a Secret:

```bash
kubectl create secret generic orbitron \
  --from-literal=DATABASE_URL=postgresql://... \
  --from-literal=JWT_SECRET=$(openssl rand -hex 32) \
  --from-literal=ENCRYPTION_KEY=$(openssl rand -hex 32)
helm install orbitron charts/orbitron --set ingress.enabled=true --set ingress.host=orbitron.example.com
```

Releases and scans still need a runner on a Docker host; set `api.env.RUNNER_URL` to reach it.

**Images.** Every push to `main` and every `v*` tag publishes `api`, `web`, `runner` and `scanner` to `ghcr.io/bugrasurucu/autonomous-devops-platform/`. Verify a signature with:

```bash
cosign verify ghcr.io/bugrasurucu/autonomous-devops-platform/api:main \
  --certificate-identity-regexp 'https://github.com/bugrasurucu/autonomous-devops-platform/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

## API

Routes are under `/api` and need `Authorization: Bearer <token>` unless marked public.

| Area | Routes |
|------|--------|
| Auth | `POST /auth/register`, `POST /auth/login` (public), `GET /auth/me`, `PUT /auth/profile`, `POST /auth/change-password`, `/auth/2fa/*`, `GET /auth/export`, `DELETE /auth/account`, `GET /auth/github` |
| Deployments | `GET /deployments/targets`, `POST /deployments`, `GET /deployments`, `GET /deployments/:id`, `…/status`, `…/logs`, `…/compare`, `…/approve`, `…/reject`, `…/rerun`, `…/rollback`, `…/restart`, `…/stop`, `…/pull-request`, `…/destroy`, `DELETE /deployments/:id` |
| Incidents | `GET /incidents`, `GET /incidents/stats`, `POST /incidents`, `POST /incidents/check`, `GET /incidents/webhook`, `POST /incidents/:id/resolve`, `POST /incidents/:id/remediate`, `POST /incidents/hooks/alertmanager/:token` (public, token in the path) |
| Agents | `GET /agents`, `GET /agents/tools`, `GET /agents/models`, `GET /agents/executions`, `POST /agents/:id/run` |
| Costs | `GET /finops`, `GET /finops/compare`, `GET /token-usage` |
| Settings | `/settings/api-keys`, `/settings/agent-models`, `GET /settings/usage`, `/notifications/channels` |
| GitHub | `GET /github/oauth-url`, `GET /github/status`, `GET /github/repos`, `DELETE /github/disconnect` |
| Account | `GET /tenants/me`, `GET /tenants/audit-logs`, `GET /tenants/audit-logs/export`, `GET /billing/plans`, `POST /billing/checkout`, `POST /billing/portal`, `POST /billing/webhook` (Stripe) |
| Operations | `GET /health`, `GET /health/ready`, `GET /metrics` (public, or `METRICS_TOKEN`) |

Live updates arrive over Socket.IO at `/socket.io/` with the same token.

## Tests and CI

```bash
npm run lint
npm test                       # backend unit tests and runner tests
```

Integration tests run against a throw-away PostgreSQL. They cover what mocks cannot: tenant isolation, the pipeline from start to approval and release, the watcher's recovery, auth against real rows, the paid-plan gate and Stripe signatures. The suite wipes every table, so it refuses to run unless `DATABASE_URL` points at a database whose name contains `test`.

```bash
docker run -d --name orbitron-pg-test -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test \
  -e POSTGRES_DB=orbitron_test -p 127.0.0.1:55432:5432 postgres:16-alpine
export DATABASE_URL=postgresql://test:test@127.0.0.1:55432/orbitron_test
npm --prefix backend exec prisma migrate deploy
npm --prefix backend run test:integration
```

Browser tests drive the web console in Chromium against the real API and an empty PostgreSQL: sign-up and sign-in, a pipeline run that fails honestly at analysis, an Alertmanager alert opening and closing an incident, notification channels refusing private addresses and hiding webhook secrets, agent settings, and an accessibility scan (axe, WCAG 2.1 AA) of every main page. No runner and no model key are needed.

```bash
docker run -d --name orbitron-e2e-pg -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test \
  -e POSTGRES_DB=orbitron_e2e -p 127.0.0.1:55433:5432 postgres:16-alpine
npm --prefix backend run build
BACKEND_URL=http://127.0.0.1:3101 npm --prefix frontend run build
npm install --prefix e2e && npm --prefix e2e exec -- playwright install chromium
npm run test:e2e               # starts the API on :3101 and the console on :3100 itself
```

| Workflow | What it does |
|----------|--------------|
| `ci.yml` | Backend: migrations and a schema-drift check, type check, lint and format, unit tests, runner tests, integration tests, build. Frontend: type check, lint, build. Helm: lint, render and validate against the Kubernetes schemas. Runner: builds the runner and job images and runs `runner/e2e.js` against real Docker. Browser: the Playwright suite above |
| `cd.yml` | Publishes the four images with SBOM, provenance and a keyless signature |
| `codeql.yml` | Code scanning for TypeScript and the workflows |

## Roadmap

1. **Apply to real cloud accounts** from the runner, with short-lived OIDC credentials injected into the job, behind the same approval.
2. **Releases to Kubernetes** from the generated manifests, next to the Docker releases.
3. **Google Cloud prices** from the Cloud Billing Catalog (it needs an API key created in your own project).
4. **A browser run of a full release** in CI, with the runner, from analysis to a probed container.

The reasoning behind the current design, and what was removed, is in [docs/plan.md](docs/plan.md).

## License

[MIT](LICENSE)
