# Orbitron

[![CI](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/ci.yml)
[![CD](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/cd.yml/badge.svg)](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/cd.yml)
[![CodeQL](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/codeql.yml/badge.svg)](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/codeql.yml)

Infrastructure agents that show their work.

Orbitron reads a Git repository and produces infrastructure code, a Dockerfile and CI/CD for AWS, GCP, Azure or Kubernetes. It then scans, plans and prices that code with real tools, holds anything destructive until a person approves it, and watches the result.

Every result is labelled. `REAL` means a tool ran and this is its output. `NOT RUN` means it did not, and nothing was filled in.

## What is real

| Level | Meaning |
|-------|---------|
| Real | Runs against real systems or data and is covered by tests |
| If installed | Runs the real tool when its binary, runner or credentials are present, and reports `NOT RUN` otherwise |
| Model | A fixed rule or price model. Useful for comparing and gating, not a substitute for the real tool |
| Planned | Not built yet, or mocked |

| Capability | Level | Notes |
|------------|-------|-------|
| Auth, JWT, roles, quotas, audit log, rate limiting | Real | bcrypt, TOTP 2FA with replay protection, signed OAuth `state`, per-IP brute-force limits |
| Organizations, members, roles | Real | Data is scoped per user and organization |
| Stripe billing and plan limits | If installed | With Stripe configured, paid plans are granted only through checkout and webhook |
| Repository analysis (GitHub, GitLab, Bitbucket) | Real | Reads manifests, Dockerfile and compose files through provider APIs |
| LLM agent reasoning (Gemini, optional kagent) | If installed | Needs `GEMINI_API_KEY` or a kagent controller. Without either, the run is labelled simulated |
| `tofu validate`, Checkov, Hadolint | Real | Ephemeral container jobs on the runner. Local binaries work in development. See [Real tool execution](#real-tool-execution) |
| `tofu plan`, `apply`, `destroy` against LocalStack | If installed | Real OpenTofu against a free AWS emulator. `apply` and `destroy` need approval. See [Provisioning](#provisioning-with-localstack) |
| Apply to a real AWS, Azure or GCP account | Planned | Needs scoped OIDC credentials in the job. Today, bundles can be delivered as a GitHub pull request and applied by your own pipeline |
| AWS and Azure prices | If installed | From each cloud's public price list when `LIVE_PRICING` is set. See [Pricing](#pricing) |
| GCP and Kubernetes prices, security score, budget gate | Model | Fixed rule and price model |
| Plan diff (`+add ~change -destroy`) | Model | Derived from the generated bundle, not from a plan against an account |
| Container deploy for previews | Real | Through the runner. Fixed image, ports 4500 to 4899 |
| Incidents from Prometheus metrics | If installed | `SIGNALS_ENABLED=true`. See [Incident signals](#incident-signals) |
| Auto-heal of Orbitron-run containers | Real | Restart, or raise memory or CPU, then verify. See [Auto-heal](#auto-heal) |
| Auto-heal of cloud resources | Planned | Such incidents stay open with a "manual action required" note and are never reported as healed |
| Demo incidents (`POST /incidents/simulate`) | Planned | Labelled `[SIMULATED]` |
| Natural-language infrastructure changes | Model | Dry run by default, needs confirmation |

## How it works

```mermaid
flowchart LR
    A["Connect repo and cloud"] --> B["Analyze"]
    B --> C["Generate IaC, Dockerfile, CI/CD"]
    C --> D["Security and cost gates"]
    D --> E["Human approval"]
    E --> F["Deploy"]
    F --> G["Verify and roll back"]
    G --> H["Observe and heal"]
```

Five agents run the pipeline in order. Every tool call passes a guardrail: unknown destructive tools are blocked, and destructive tools in `production` need explicit approval.

| Agent | Job |
|-------|-----|
| Bootstrap | Reads the repo: language, framework, port, Dockerfile, database needs |
| Infra | Writes OpenTofu or Terraform for the chosen cloud, then validates and scans it |
| FinOps | Prices the plan and blocks deployments over budget |
| Pipeline | Writes the Dockerfile, compose file, GitHub Actions workflow and Kubernetes manifests |
| SRE | Detects incidents and runs the sense, analyze, act, verify loop |

You can register your own agents with `POST /api/agents/custom`. They get read-only tools by default.

## Architecture

```mermaid
flowchart TD
    UI["Next.js dashboard :3000"] -->|REST, WebSocket, SSE| API["NestJS API :3001"]
    API --> DB[("PostgreSQL")]
    API --> R[("Redis")]
    API --> AG["Agent runtime"]
    AG --> GR{"Tool guardrails"}
    GR --> T1["Rule and price models"]
    GR --> RUN["Runner"]
    RUN --> JOB["Ephemeral jobs: tofu, checkov, hadolint"]
    AG --> LLM["Gemini or kagent, optional"]
    API --> GH["GitHub, GitLab, Bitbucket"]
    API --> PM["/api/metrics"] --> GF["Prometheus and Grafana"]
```

- **Backend:** NestJS 11, Prisma, PostgreSQL 16, Redis, Socket.IO
- **Frontend:** Next.js 16 (App Router), React, Recharts
- **Agents:** `backend/src/agents` (registry, guardrails, tools) and `backend/src/kagent-bridge`
- **Deployments:** `backend/src/deployments` (orchestration, bundles, pricing) and `backend/src/providers`
- **Runner and jobs:** `runner/` and `scanner/`
- **Packaging:** Dockerfiles, `docker-compose*.yml`, Helm chart in `charts/orbitron`, reference Terraform in `infrastructure/terraform`

More in [docs/architecture.md](docs/architecture.md) and [docs/adr](docs/adr).

## Quick start

You need Node.js 20 or newer and Docker.

```bash
cp .env.example .env     # set JWT_SECRET and ENCRYPTION_KEY, see Configuration
docker compose up --build -d
```

| Service | URL |
|---------|-----|
| Dashboard | http://localhost:3000 |
| API | http://localhost:3001/api |
| Prometheus | http://localhost:9090 |
| Grafana | http://localhost:3002 |

To develop with hot reload:

```bash
docker compose up postgres redis -d

cd backend && npm install && npx prisma generate && npx prisma migrate deploy
npm run start:dev                                # http://localhost:3001

cd ../frontend && npm install && npm run dev     # http://localhost:3000
```

Then:

1. Register in the dashboard. Passwords need at least 8 characters.
2. Open **Repositories**, connect GitHub, pick a repo and choose **Deploy**.
3. Open **Pipeline** and expand a stage to see which tools ran for real and which reported `NOT RUN`.
4. Open **Deployments** to read the generated bundle, plan diff, security gate and cost report.

### The runner

The API container has no Docker socket and no Docker CLI. Containers and scan jobs go through the small [`runner`](runner/) service, the only component that mounts `/var/run/docker.sock`. It accepts a short list of calls protected by a token. A compromised API cannot ask it for arbitrary images, mounts or flags. The socket is still root-equivalent on the runner's host, so treat that host accordingly.

```bash
RUNNER_TOKEN=$(openssl rand -hex 24) RUNNER_URL=http://runner:4600 docker compose --profile live up -d
```

Without `RUNNER_URL` the API falls back to the local Docker CLI. That is meant only for `npm run start:dev` on your own machine.

## Configuration

Copy [`.env.example`](.env.example) to `.env`. The important variables:

| Variable | Required | Purpose |
|----------|----------|---------|
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `JWT_SECRET` | In production | At least 32 random characters. The API refuses to start in production without it |
| `ENCRYPTION_KEY` | In production | At least 32 random characters. Encrypts stored GitHub and cloud credentials and TOTP secrets |
| `FRONTEND_URL` | Yes | Comma-separated allowed origins for CORS and WebSocket |
| `ADMIN_EMAILS` | No | Comma-separated, exact email matches that get admin rights and unlimited quota |
| `GEMINI_API_KEY` | No | Turns on LLM agent reasoning |
| `KAGENT_API_URL` | No | Use kagent on Kubernetes instead of the local runtime |
| `STRIPE_*` | No | Billing. When set, paid plans can only be activated through Stripe |
| `REDIS_URL` | No | Shared rate limiting. Falls back to memory |
| `LIVE_PRICING` | No | `aws`, `azure` or `aws,azure` for live prices |

Generate secrets with `openssl rand -hex 32`. `docker-compose.prod.yml` fails fast if `JWT_SECRET` or `ENCRYPTION_KEY` is missing.

## Real tool execution

When an agent calls `iac.plan` or `security.scan`, Orbitron runs the real tools. With `RUNNER_URL` set they run as ephemeral jobs on the runner (recommended). In development they can run as local child processes with `SCAN_MODE=local`.

| Tool | What runs |
|------|-----------|
| OpenTofu or Terraform | `init -backend=false` then `validate -json` on the generated `.tf` files |
| Checkov | `checkov -d <dir> -o json` over IaC, Kubernetes and CI files |
| Hadolint | `hadolint --format json` per Dockerfile |

Build the job image once with `docker compose --profile live build scanner`. If it is missing, the result is `NOT RUN`, never a pass.

**Inputs.** Files are validated in the API and again on the runner: absolute and `..` paths are dropped, with at most 50 files, 256 KB each and 4 MB in total ([`external-tools.ts`](backend/src/agents/external-tools.ts)).

**Each job** (`scanner/` image with OpenTofu, Checkov and Hadolint):

- is one tool in one container, with artifacts streamed in as a tar on stdin, removed when it ends
- runs as a non-root user (uid 10001) on a read-only root filesystem with a memory-backed work directory
- drops all capabilities, sets `no-new-privileges`, and limits processes to 256
- gets 1 GB of memory and 2 CPUs. `validate` gets 3 GB and a 1.5 GB work directory because it unpacks provider binaries
- sees no environment variables and pulls no images
- has no network for Checkov and Hadolint. Only `tofu validate` has network, to fetch providers
- is killed on timeout or when the caller disconnects

Callers cannot influence any Docker flag. The local fallback uses `execFile` with a minimal environment, so tools never see `JWT_SECRET`, API keys or database URLs.

Tool output is appended to the agent step as `REAL: … | NOT RUN: …`, and step metadata carries `realExecution: true|false`. A model estimate is never shown as a real scan.

For local development without the runner:

```bash
brew install opentofu hadolint checkov     # macOS, all open source
```

### Provider mirror

Jobs that run `tofu init` mount a read-only volume, `orbitron-tf-mirror`, that holds provider packages. `hashicorp/aws` then installs from disk in seconds instead of downloading about 140 MB for each job. Measured: filling the mirror takes 9 seconds once, then an offline `init` and `validate` take 4.

- Only the runner fills it, in a trusted job, from its own `MIRROR_PROVIDERS` list. The default is `aws`, `random`, `null` and `archive`.
- Callers cannot choose what is mirrored, and jobs cannot write to it, so one tenant cannot poison another's providers.
- The runner fills it on first start. Set `MIRROR_AUTO=off` to skip that, or `RUNNER_MIRROR=off` to disable the mirror.
- Refresh it with:

  ```bash
  docker compose exec runner sh -c 'wget -qO- --post-data "{}" --header "Authorization: Bearer $RUNNER_TOKEN" http://127.0.0.1:4600/v1/mirror/refresh'
  ```

Trade-offs. A mirrored provider resolves only to the mirrored version, so a config that pins another version fails with `no available releases match` until you refresh or turn the mirror off. Providers not in the list are still downloaded from the registry. Packages are verified when fetched, and `init` later reports them as `unauthenticated`.

## Provisioning with LocalStack

Orbitron can run real `tofu plan`, `apply` and `destroy` without a cloud account by targeting [LocalStack Community](https://github.com/localstack/localstack), a free AWS emulator.

```bash
# Recommended: jobs on the runner. The API needs no tofu and no Docker access.
export RUNNER_TOKEN=$(openssl rand -hex 24) RUNNER_URL=http://runner:4600
export RUNNER_PROVISION=localstack PROVISION_MODE=localstack     # both are off by default
docker compose --profile live --profile localstack up -d --build

# Development without the runner: tofu on your machine against localhost:4566
docker compose --profile localstack up -d localstack
export PROVISION_MODE=localstack SCAN_MODE=local
```

| Agent tool | Behavior |
|------------|----------|
| `iac.plan` | `tofu validate` and a real `tofu plan`, with resource counts from the plan JSON |
| `iac.apply` | Plan and apply. Refused unless `approvedByHuman: true`, in every environment |
| `cloud.destroy` | Real `tofu destroy` from the deployment's saved state. Same approval rule |

What keeps it safe ([`provision-runner.ts`](backend/src/agents/provision-runner.ts)):

- The endpoint is limited to local hosts, credentials are dummy values, and a generated override retargets the `aws` provider.
- `PROVISION_MODE=aws` is deliberately not a valid mode.
- On the runner, each of `plan`, `apply` and `destroy` is a fresh container with the same limits as a scan job (3 GB and 1.5 GB of work space). The runner, not the API, fixes the endpoint (`PROVISION_ENDPOINT`), the Docker network, the credentials and the image, and writes the provider override. Callers send only `.tf` files, a deployment id and a region.
- Provisioning is a second opt-in on the runner (`RUNNER_PROVISION=localstack`), and `apply` and `destroy` need `approved=true` there as well.
- State and the applied configuration live in one Docker volume per deployment (`orbitron-prov-<id>`). A later `destroy` finds what `apply` created and removes the volume. Only one job per deployment runs at a time.
- `plan` reads existing state, so it reports real drift.
- The rule model and the real plan can disagree. The model once counted 4 resources where tofu planned 3. The real number wins and both are shown.

LocalStack Community does not emulate every service. RDS and parts of ECS are paid features, so bundles that use them fail to plan there.

## Pricing

Cost reports price the generated architecture for production, staging and development.

- **AWS and Azure can be live.** With `LIVE_PRICING=aws,azure` the lines come from each cloud's public price list. No account or key is needed. Prices are cached for 24 hours and fetched in the background.
  - AWS: Fargate ARM, RDS PostgreSQL with gp3 storage, and the Application Load Balancer, from the AWS Price List (about 32 MB for RDS). Region from `PRICING_REGION`, default `us-east-1`.
  - Azure: Container Apps, PostgreSQL Flexible Server B1ms and Container Registry Basic, from the Azure Retail Prices API. Region from `AZURE_PRICING_REGION`, default `eastus`.
- **Everything else is an estimate.** GCP, Kubernetes, and any provider whose live prices are off or unreachable use a fixed model. Each line carries `source: live` or `source: estimate`, and the report has a `livePriced` flag.
- **Not included:** NAT gateway, data transfer and public IPv4 on AWS, and Log Analytics and data transfer on Azure. Live totals are therefore lower than a real bill.
- The Azure Container Apps line assumes replicas are always on and billed at the idle rate. Request time and the monthly free grant are not modelled.

## Incident signals

Set `SIGNALS_ENABLED=true` and Orbitron polls Prometheus, which is already in the compose stack, and opens an incident when a metric stays in breach. This was verified against a real Prometheus scraping a real `prom-client` endpoint.

| Rule | PromQL (job `orbitron-backend`) | Default threshold | Severity |
|------|---------------------------------|-------------------|----------|
| `target-down` | `up` | `== 0` for 2 checks | critical |
| `cpu` | `rate(process_cpu_seconds_total[1m]) * 100` | `> 85 %` | high |
| `memory` | `process_resident_memory_bytes / 1024 / 1024` | `> 1024 MB` | high |
| `event-loop` | `nodejs_eventloop_lag_p99_seconds` | `> 0.5 s` | medium |

A breach must persist for `SIGNAL_CONSECUTIVE` checks (default 3). One sustained breach opens one incident, with a 15-minute cooldown, and a recovery resets it. Missing data or an unreachable Prometheus counts as no signal, never as an incident. Incidents belong to the first `ADMIN_EMAILS` user because these are platform-level signals. Tunables are in [`.env.example`](.env.example). Code: [`signals/`](backend/src/incidents/signals).

## Auto-heal

Auto-heal only claims what it did.

| Incident | What happens |
|----------|--------------|
| Tagged with a deployment (`[deploy:DEP-…]`, or `deployId` in an alarm webhook) | A real action on that deployment's `orbitron-live-*` container. CPU doubles the CPUs (max 4), memory doubles memory (max 2048 MB), anything else restarts it. The incident resolves only if the container is verified running afterwards. Otherwise it stays active with the failure recorded |
| Real incident with no target, such as a Prometheus platform signal | Stays active. The SRE agent records the recommended runbook and "manual action required" |
| `[Simulated]` demo incident | Resolves with a `[SIMULATED]` label |

Safeguards ([`remediation.ts`](backend/src/incidents/remediation.ts)): an action allow-list, a sanitized container name, `execFile` with no shell, hard ceilings, and no action when the container does not exist.

## Security model

| Area | Control |
|------|---------|
| Secrets | `JWT_SECRET` and `ENCRYPTION_KEY` are mandatory and at least 32 characters in production |
| Authentication | bcrypt, TOTP 2FA with replay protection, signed OAuth `state`, validated DTOs on register and login |
| Authorization | JWT guard on every non-public route. Data is scoped by user and organization. Admin quota only through `ADMIN_EMAILS` |
| Plan changes | Downgrades are free. With Stripe configured, paid upgrades need checkout. In production they are blocked unless `ALLOW_SELF_SERVICE_PLAN_CHANGE=true`, which is for development only |
| Transport | Helmet headers, strict CORS and WebSocket origin allow-list, JWT-authenticated SSE at `/api/logs/stream` |
| Agents | Per-agent tool allow-lists, fail-closed on unknown destructive tools, human approval for production destroy |
| Command execution | Docker and scanner commands use `execFile` with argument arrays, never a shell string |
| Generated HTML | Deployment fields are HTML-escaped before they go into the live-container page |
| Supply chain | CodeQL, Dependabot, and a clean `npm audit --omit=dev` for backend and frontend |

Report vulnerabilities privately. See [SECURITY.md](SECURITY.md).

## Multi-cloud targets

| Concept | AWS | GCP | Azure | Kubernetes |
|---------|-----|-----|-------|------------|
| Container | App Runner, ECS Fargate | Cloud Run | Container Apps | Deployment and Service |
| Registry | ECR | Artifact Registry | ACR | GHCR, Harbor |
| PostgreSQL | RDS, Aurora Serverless v2 | Cloud SQL | Flexible Server | CloudNativePG |
| Secrets | Secrets Manager | Secret Manager | Key Vault | External Secrets |
| Monitoring | CloudWatch | Cloud Monitoring | Azure Monitor | Prometheus |
| Keyless identity | IAM OIDC role | Workload Identity Federation | Federated credential | ServiceAccount |

Keyless setup: [docs/cloud-setup/keyless-oidc-guide.md](docs/cloud-setup/keyless-oidc-guide.md).

## API

Routes live under `/api` and need `Authorization: Bearer <JWT>` unless noted. The full, current list is served as OpenAPI 3.1 at `GET /api/openapi.json` and in the dashboard under **OpenAPI**.

| Area | Representative endpoints |
|------|--------------------------|
| Auth | `POST /auth/register`, `POST /auth/login`, `GET /auth/me`, `/auth/2fa/*`, `PUT /auth/plan` |
| Agents | `GET /agents`, `POST /agents/custom`, `POST /agents/:id/trigger`, `GET /agents/tools`, `GET /agents/benchmark` |
| Deployments | `POST /deploy`, `GET /deployments`, `…/artifacts`, `…/plan-diff`, `…/releases`, `…/github-pr`, `…/nl-mutate`, `…/promote`, `…/rollback`, `…/destroy`, `…/live-container` |
| FinOps | `GET /finops`, `GET /finops/opa-evaluate`, `GET /cost/usage`, `GET /token-usage` |
| SRE | `GET /incidents`, `POST /incidents/webhook/:provider`, `POST /incidents/:id/auto-heal`, `GET /incidents/runbooks` |
| Tenancy | `GET /tenants/me`, `GET /tenants/audit-logs`, `POST /tenants/:id/members` |
| Billing | `GET /billing/plans`, `POST /billing/checkout`, Stripe webhook |
| Ops | `GET /health`, `GET /health/ready`, `GET /metrics`, `GET /logs/stream` (JWT in `?token=`) |

## Testing and CI

```bash
cd backend
npm test                       # unit tests
npx tsc --noEmit && npm run build
```

**Integration tests** run against a real, throw-away PostgreSQL. They cover what mocks cannot: tenant isolation (deployments, incidents, API keys), the orchestrator's run loop (stage order and hand-off, failure and blocking, the FinOps gate, cancellation mid-run, with only the LLM call stubbed), honest auto-heal, auth against real rows, the paid-plan gate, and Stripe webhook signatures. Forged, wrong-secret and tampered payloads are rejected.

```bash
docker run -d --name orbitron-pg-test -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test \
  -e POSTGRES_DB=orbitron_test -p 127.0.0.1:55432:5432 postgres:16-alpine
cd backend
export DATABASE_URL="postgresql://test:test@127.0.0.1:55432/orbitron_test?schema=public"
npx prisma migrate deploy
npm run test:integration
```

The suite truncates every table, so it refuses to run unless `DATABASE_URL` points at a local database whose URL contains `test`. The tests were mutation-checked: removing the user scoping from `findOne` or `resolve`, or the paid-plan gate, makes them fail.

**Migrations.** History is one generated baseline (`prisma/migrations/20260617000000_baseline`). CI applies it with `prisma migrate deploy` and fails on schema drift. The container entrypoint runs `migrate deploy`, never `db push`, and adopts a database created with `db push` as the baseline.

**CI** (`.github/workflows/ci.yml`) type-checks, runs unit tests, runs the integration suite against a Postgres service, and builds backend and frontend. A `runner-e2e` job builds the runner and scanner images and runs `runner/e2e.js` against real Docker: real Checkov, Hadolint and `tofu validate` jobs, the provider mirror with an offline `init`, the live-container lifecycle, rejected requests, and a check that no containers are left behind. CD publishes images to GHCR and lints the Helm chart. CodeQL runs on every push.

## Roadmap

In order of value:

1. **Real cloud apply.** Run `plan` and `apply` against real accounts from the runner, with scoped OIDC credentials injected into the job, behind the approval gate.
2. **GCP prices.** AWS and Azure are live. The GCP Cloud Billing Catalog needs a free API key that you create in your own project. After that, NAT and data-transfer lines.
3. **Cloud-side incidents.** Prometheus signals and container auto-heal are real. Add CloudWatch and Cloud Monitoring ingestion, and remediation of cloud resources through the approval-gated runner.
4. **Test depth.** Frontend tests and Cypress end-to-end runs in CI.

Current status is in [ORBITRON_PRODUCTION_PLAN.md](ORBITRON_PRODUCTION_PLAN.md). The original audit and plan, in Turkish, is [ORBITRON_MASTER_PLAN.md](ORBITRON_MASTER_PLAN.md).

## More documentation

- [Architecture](docs/architecture.md), [getting started](docs/getting-started.md) and [ADRs](docs/adr)
- [Keyless OIDC guide](docs/cloud-setup/keyless-oidc-guide.md)
- [Contributing](CONTRIBUTING.md), [security policy](SECURITY.md) and [code of conduct](CODE_OF_CONDUCT.md)

## License

See [LICENSE](LICENSE).
