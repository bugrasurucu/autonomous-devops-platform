# 🪐 Orbitron — Autonomous Multi-Cloud DevOps Platform

[![CI](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/ci.yml)
[![CD](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/cd.yml/badge.svg)](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/cd.yml)
[![CodeQL](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/codeql.yml/badge.svg)](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/codeql.yml)

> **Point it at a repository, pick a cloud, and let a team of agents plan, gate and ship it — with a human approving anything destructive.**

Orbitron is a multi-agent DevOps platform. It analyzes a Git repository, produces infrastructure-as-code, container and CI/CD configuration for **AWS, GCP, Azure or Kubernetes**, runs security and cost gates, and then watches the result with a Sense → Analyze → Act → Verify (SAAV) self-healing loop.

> [!IMPORTANT]
> **Read this first — what is real and what is not.** Orbitron is an actively developed platform, not a finished autonomous product. The README labels every capability with a maturity level (see [Maturity levels](#-maturity-levels)). In short: the API, auth, tenancy, billing, guardrails and UI are real; the agents' *planning* is real LLM or deterministic logic; **cloud provisioning (`tofu apply`) is not executed by the platform yet**; and security/IaC scanners run **for real only when the binaries are installed on the API host** — otherwise the output says `NOT RUN` instead of pretending.

---

## 📑 Table of contents

1. [How it works](#-how-it-works)
2. [Maturity levels](#-maturity-levels)
3. [Architecture](#-architecture)
4. [Quick start](#-quick-start)
5. [Configuration](#-configuration)
6. [Real tool execution](#-real-tool-execution-opentofu-checkov-hadolint) · [Provisioning](#-provisioning-free-localstack-mode) · [Incident signals](#-incident-signals-free-prometheus) · [Remediation](#-remediation-what-auto-heal-really-does)
7. [Security model](#-security-model)
8. [Multi-cloud matrix](#-multi-cloud-target-matrix)
9. [API overview](#-api-overview)
10. [Testing & CI](#-testing--ci)
11. [Roadmap](#-roadmap)
12. [Documentation](#-documentation)

---

## ✨ How it works

```mermaid
flowchart LR
    A["1. Connect repo + cloud"] --> B["2. Analyze repo"]
    B --> C["3. Generate IaC, Dockerfile, CI/CD"]
    C --> D["4. Security + cost gates"]
    D --> E["5. Human approval"]
    E --> F["6. Deploy"]
    F --> G["7. Verify + rollback"]
    G --> H["8. Observe + self-heal"]
```

Five specialized agents run the pipeline in sequence. Every tool an agent calls passes through a **guardrail**: unknown destructive tools are blocked (fail-closed), and destructive tools in `production` require explicit human approval.

| Agent | Responsibility |
|-------|----------------|
| 🔍 **Bootstrap** | Scans the repo: language, framework, port, Dockerfile, database needs |
| 🏗️ **Infra** | Produces OpenTofu/Terraform for the selected cloud; validates and scans it |
| 💰 **FinOps** | Estimates monthly cost and blocks deployments that exceed the budget |
| ⚡ **Pipeline** | Generates Dockerfile, compose, GitHub Actions and Kubernetes manifests |
| 🛡️ **SRE** | Detects incidents and runs the SAAV remediation loop |

You can also register your own agents (**BYOA**, `POST /api/agents/custom`); they get read-only tools by default.

---

## 📊 Maturity levels

| Level | Meaning |
|-------|---------|
| 🟢 **Real** | Executes against real systems / real data and is covered by tests |
| 🟡 **Real if installed** | Runs the real tool when its binary or credentials are present; otherwise reports `NOT RUN` |
| 🟠 **Deterministic model** | Rule-based engine that models the real tool's behavior (no external call). Useful for gating and demos, **not** a substitute for the real scanner |
| 🔴 **Simulated / planned** | Mocked or not implemented yet |

| Capability | Level | Notes |
|------------|:-----:|-------|
| Auth, JWT, RBAC, quotas, audit log, rate limiting | 🟢 | bcrypt, RFC 6238 TOTP 2FA with replay protection, signed OAuth `state`, per-IP brute-force limits, Redis rate limiter with in-memory fallback |
| Multi-tenancy (organizations, members, roles) | 🟢 | Per-user/org scoping on deployments, agents, keys |
| Stripe billing & plan gating | 🟡 | With Stripe configured, paid plans are granted only via checkout/webhook; without it, upgrades are a dev-only convenience |
| Repository analysis (GitHub / GitLab / Bitbucket) | 🟢 | Reads manifests, Dockerfile, compose via provider APIs |
| LLM agent reasoning (Gemini, optional kagent on K8s) | 🟡 | Needs `GEMINI_API_KEY` or a kagent controller. Without either, a **simulated** run is returned and labeled |
| `tofu`/`terraform validate` on generated IaC | 🟡 | Runs if `tofu` or `terraform` is on `PATH` |
| Checkov scan of IaC / K8s / CI files | 🟡 | Runs if `checkov` is on `PATH` |
| Hadolint on Dockerfiles | 🟡 | Runs if `hadolint` is on `PATH` |
| Security gate score, OPA-style FinOps gate | 🟠 | Deterministic rule model (`evaluateSecurityGate`) used alongside, not instead of, real scanners |
| Multi-cloud cost comparison & 30-day projection | 🟡 / 🟠 | **AWS and Azure lines can be live**: AWS (Fargate ARM, RDS PostgreSQL + gp3, ALB) from AWS's public Price List (~32 MB for RDS), Azure (Container Apps, PostgreSQL Flexible B1ms, ACR Basic) from the public Azure Retail Prices API. Enable with `LIVE_PRICING=aws,azure` (no account or key, cached 24 h). GCP and Kubernetes lines, and any provider with live pricing off or unreachable, stay a static model; every line carries `source: live \| estimate`. NAT gateway, data transfer and public IPv4 are not priced |
| OpenTofu plan diff (`+add ~change -destroy`) | 🟠 | Structured diff derived from the generated bundle, not from `tofu plan` against a real account |
| Provisioning (`tofu plan/apply/destroy`) against **LocalStack** | 🟡 | Real OpenTofu runs against a free local AWS emulator when `PROVISION_MODE=localstack`; apply/destroy need explicit approval. See [Provisioning](#-provisioning-free-localstack-mode) · [Incident signals](#-incident-signals-free-prometheus) |
| Provisioning against a **real cloud account** | 🔴 | Intentionally not implemented: needs scoped OIDC credentials and an isolated runner. Bundles can be delivered as a GitHub Setup PR and applied by your own pipeline |
| Local Docker container deploy (dev mode) | 🟢 | Through the `runner` service (the only holder of the Docker socket) or, in development, the local docker CLI; fixed image, ports 4500–4899 |
| Incident detection from **real Prometheus metrics** | 🟡 | `SIGNALS_ENABLED=true` polls Prometheus (CPU, memory, event-loop lag, target down) and opens debounced incidents. See [Incident signals](#-incident-signals-free-prometheus) |
| SAAV remediation of Orbitron-run containers | 🟢 | Real `docker restart` / raise memory / raise CPU on `orbitron-live-*` containers, ceilings enforced, result **verified** before an incident is resolved. See [Remediation](#-remediation-what-auto-heal-really-does) |
| SAAV remediation of cloud resources (ECS, RDS, …) | 🔴 | Not executed. Such incidents stay **open** with a "manual action required" note — they are never reported as healed |
| Demo incidents (`POST /incidents/simulate`) | 🔴 | Simulated and labelled `[Simulated]` / `[SIMULATED]` |
| Natural-language infra mutation | 🟠 | Dry-run by default, requires confirmation |
| Observability (Prometheus, Grafana, OTel-style traces) | 🟡 | Prometheus scrape endpoint is real; trace explorer data is generated by the platform |

---

## 🏗️ Architecture

```mermaid
flowchart TD
    UI["Next.js Dashboard :3000"] -->|REST + WebSocket + SSE| API["NestJS API :3001"]
    API --> DB[("PostgreSQL / Prisma")]
    API --> R[("Redis")]
    API --> AG["Agent runtime"]
    AG --> GR{"Tool guardrails"}
    GR --> T1["Deterministic engines"]
    GR --> T2["Real binaries: tofu · checkov · hadolint"]
    AG --> LLM["Gemini / kagent (optional)"]
    API --> GH["GitHub / GitLab / Bitbucket"]
    API --> DK["Local Docker (dev mode)"]
    API --> PM["/api/metrics"] --> GF["Prometheus + Grafana"]
```

- **Backend:** NestJS 11, Prisma, PostgreSQL 16, Redis, Socket.IO
- **Frontend:** Next.js 16 (App Router), React, Recharts
- **Agents:** `backend/src/agents` (registry, guardrails, tool execution), `backend/src/kagent-bridge` (LLM / kagent runtime)
- **IaC & deploy:** `backend/src/deployments` (orchestration, bundle generation), `backend/src/providers` (cloud adapter catalog)
- **Packaging:** Dockerfiles, `docker-compose*.yml`, Helm chart in `charts/orbitron`, reference Terraform in `infrastructure/terraform`

More detail: [docs/architecture.md](docs/architecture.md) and [docs/adr](docs/adr).

---

## 🛠️ Quick start

**Prerequisites:** Node.js 20+, Docker (for Postgres/Redis and optional live containers).

### Docker Compose

```bash
cp .env.example .env     # then set JWT_SECRET and ENCRYPTION_KEY (see Configuration)
docker compose up --build -d
```

| Service | URL |
|---------|-----|
| Dashboard | http://localhost:3000 |
| API | http://localhost:3001/api |
| Prometheus | http://localhost:9090 |
| Grafana | http://localhost:3002 |

### Local development

```bash
docker compose up postgres redis -d

cd backend && npm install && npx prisma generate && npx prisma migrate deploy
npm run start:dev                     # http://localhost:3001

cd ../frontend && npm install && npm run dev   # http://localhost:3000
```

### Try the flow

1. Register in the dashboard (password ≥ 8 characters).
2. **Repositories** → connect GitHub (username or PAT) → pick a repo → **Deploy**.
3. **Pipeline**: watch the five stages; expand a stage to see which tools **really ran** and which reported `NOT RUN`.
4. **Deployments**: inspect the generated bundle, plan diff, security gate and cost report.

> [!WARNING]
> **Live containers and the Docker socket.** The API container has **no** Docker socket and **no** docker CLI. Live containers run through the small [`runner`](runner/) service — the only component that mounts `/var/run/docker.sock` — which accepts a narrow, token-protected API: a fixed `nginx:alpine` image, `orbitron-live-*` names, host ports 4500–4899, memory ≤ 2048 MB and cpus ≤ 4. A compromised API cannot ask it for arbitrary containers, images, mounts or flags. The socket is still root-equivalent on the host that runs the runner, so treat that host accordingly.
>
> ```bash
> RUNNER_TOKEN=$(openssl rand -hex 24) RUNNER_URL=http://runner:4600 docker compose --profile live up -d
> ```
>
> Without `RUNNER_URL` the API uses the local docker CLI, which is only meant for `npm run start:dev` on your own machine.

---

## ⚙️ Configuration

Copy [`.env.example`](.env.example) to `.env`. The important variables:

| Variable | Required | Purpose |
|----------|:--------:|---------|
| `DATABASE_URL` | ✅ | PostgreSQL connection string |
| `JWT_SECRET` | ✅ in production | ≥ 32 random chars. The API **refuses to start** in production without a strong value |
| `ENCRYPTION_KEY` | ✅ in production | ≥ 32 random chars. Encrypts stored GitHub/cloud credentials and TOTP secrets |
| `FRONTEND_URL` | ✅ | Comma-separated list of allowed origins (CORS and WebSocket). Other origins are rejected |
| `ADMIN_EMAILS` | optional | Comma-separated, **exact** e-mail matches that get admin/unlimited quota |
| `GEMINI_API_KEY` | optional | Enables LLM agent reasoning |
| `KAGENT_API_URL` | optional | Use kagent on Kubernetes instead of the local runtime |
| `STRIPE_*` | optional | Billing. When set, paid plans can only be activated through Stripe |
| `REDIS_URL` | optional | Distributed rate limiting (falls back to in-memory) |

Generate strong secrets with:

```bash
openssl rand -hex 32
```

`docker-compose.prod.yml` fails fast if `JWT_SECRET` or `ENCRYPTION_KEY` is missing.

---

## 🔧 Real tool execution (OpenTofu, Checkov, Hadolint)

When an agent calls `iac.plan` or `security.scan` with generated files, Orbitron runs the real scanners — **as ephemeral jobs on the [`runner`](runner/)** when `RUNNER_URL` is set (recommended), or as local child processes when the tools are installed on the API host (`SCAN_MODE=local`, development):

| Tool | Binary | What runs |
|------|--------|-----------|
| IaC validation | `tofu` or `terraform` | `init -backend=false` + `validate -json` on the generated `.tf` files |
| Policy scan | `checkov` | `checkov -d <tmp> -o json` over IaC, K8s and CI files |
| Dockerfile lint | `hadolint` | `hadolint --format json` per Dockerfile |

Safety properties ([`external-tools.ts`](backend/src/agents/external-tools.ts)):

- Files are validated once (absolute or `..` paths dropped; ≤ 50 files, ≤ 256 KB each, ≤ 4 MB total) and the runner re-validates them.
- **Runner jobs** (`scanner/` image: OpenTofu + Checkov + Hadolint): one tool per container, artifacts streamed in as a tar on stdin, then `--rm`, **non-root (uid 10001), read-only root filesystem, tmpfs workdir, all capabilities dropped, `no-new-privileges`, 1 GB / 2 CPU / 256 pids (3 GB and a 1.5 GB workdir for `validate`, which unpacks provider binaries), no environment, no image pulls**. Checkov and Hadolint run with `--network none`; only `tofu validate` has network, because `init` downloads providers. Callers cannot influence any docker flag. Build the image with `docker compose --profile live build scanner`; if it is missing the result is `NOT RUN`, never a pass.
- The local fallback runs via `execFile` (no shell), with a timeout and a **minimal environment** — tools never see `JWT_SECRET`, API keys or database URLs.
- **Provider mirror.** Jobs that run `tofu init` mount a read-only volume (`orbitron-tf-mirror`) holding provider packages, so `validate`/`plan`/`apply` install `hashicorp/aws` from disk in seconds instead of downloading ~140 MB per job (measured: mirror fill 9 s once, then offline `init` + `validate` in 4 s). Only the **runner** fills it, in a trusted job, from its own `MIRROR_PROVIDERS` list (default `aws`, `random`, `null`, `archive`); callers cannot choose what is mirrored, and jobs cannot write to it, so one tenant cannot poison another's providers. The runner fills it on first start (`MIRROR_AUTO=off` to skip); refresh with `docker compose exec runner sh -c 'wget -qO- --post-data "{}" --header "Authorization: Bearer $RUNNER_TOKEN" http://127.0.0.1:4600/v1/mirror/refresh'`. Trade-offs: a mirrored provider resolves only to the mirrored version, so a config pinning another version fails with `no available releases match` until you refresh or set `RUNNER_MIRROR=off`; providers not in the list are still downloaded from the registry; mirrored packages are verified when they are fetched, and `init` reports them as `unauthenticated` afterwards.
- Tools run via `execFile` (no shell), with a timeout and a **minimal environment** — they never see `JWT_SECRET`, API keys or database URLs.
- The tool output is appended to the agent step as `REAL: … | NOT RUN: …`, and step metadata carries `realExecution: true|false`. A deterministic estimate is never shown as a real scan.

For local development without the runner, install the tools on your machine to turn the 🟡 rows green:

```bash
brew install opentofu hadolint checkov     # macOS (all free / open source)
```

---

## 🧪 Provisioning (free, LocalStack mode)

Orbitron can run **real** `tofu plan` / `apply` / `destroy` without a cloud account by targeting [LocalStack Community](https://github.com/localstack/localstack), a free AWS emulator.

```bash
# Recommended: provisioning runs as ephemeral jobs on the runner (the API needs no tofu and no Docker access)
export RUNNER_TOKEN=$(openssl rand -hex 24) RUNNER_URL=http://runner:4600
export RUNNER_PROVISION=localstack PROVISION_MODE=localstack          # both off by default
docker compose --profile live --profile localstack up -d --build

# Development without the runner: tofu on your machine against localhost:4566
docker compose --profile localstack up -d localstack
export PROVISION_MODE=localstack SCAN_MODE=local
```

| Agent tool | Behavior |
|------------|----------|
| `iac.plan` | `tofu validate` + real `tofu plan`, resource counts from the plan JSON |
| `iac.apply` | Plan + apply. **Refused unless `approvedByHuman: true`**, in every environment |
| `cloud.destroy` | Real `tofu destroy` using the deployment's saved state. Same approval rule |

Safety properties ([`provision-runner.ts`](backend/src/agents/provision-runner.ts)): the endpoint is restricted to local hosts, credentials are dummy values, a generated override retargets the `aws` provider, each deployment has its own state workspace, and `PROVISION_MODE=aws` is deliberately **not** a valid mode. Note the deterministic plan model and the real plan can disagree (the model counted 4 resources where tofu planned 3) — the real number wins and both are shown.

**Runner jobs.** With `RUNNER_URL` set, `plan` / `apply` / `destroy` each run in a fresh container from the `scanner/` image: non-root, read-only root filesystem, tmpfs workdir (1.5 GB, for provider binaries), all capabilities dropped, `no-new-privileges`, 3 GB / 2 CPU / 256 pids. The **runner**, not the API, fixes the emulator endpoint (`PROVISION_ENDPOINT`, local hosts only), the Docker network, the dummy credentials and the image, and generates the provider override itself; callers only send `.tf` files, a deployment id and a region. Provisioning is a second opt-in on the runner (`RUNNER_PROVISION=localstack`) and `apply` / `destroy` need `approved=true` there as well. Terraform state and the applied configuration live in a per-deployment Docker volume (`orbitron-prov-<id>`), so a later `destroy` finds what `apply` created and removes the volume afterwards; one job per deployment at a time. Jobs have network access (provider download, LocalStack) — fine for an emulator, which is why there is still no real-AWS mode.

Limits: LocalStack Community does not emulate every service (for example RDS and parts of ECS are paid features), so bundles using them will fail to plan there.

---

## 📈 Incident signals (free, Prometheus)

Set `SIGNALS_ENABLED=true` and Orbitron polls Prometheus (already part of the compose stack) and opens a real incident when a metric stays in breach. Verified against a real Prometheus container scraping a real `prom-client` endpoint.

| Rule | PromQL (job `orbitron-backend`) | Default threshold | Severity |
|------|-------------------------------|-------------------|----------|
| `target-down` | `up` | `== 0` for 2 checks | critical |
| `cpu` | `rate(process_cpu_seconds_total[1m]) * 100` | `> 85 %` | high |
| `memory` | `process_resident_memory_bytes / 1024 / 1024` | `> 1024 MB` | high |
| `event-loop` | `nodejs_eventloop_lag_p99_seconds` | `> 0.5 s` | medium |

Behavior ([`signals/`](backend/src/incidents/signals)): a breach must persist for `SIGNAL_CONSECUTIVE` checks (default 3), one sustained breach opens **one** incident (15-minute cooldown), a recovery resets it, and missing data or an unreachable Prometheus is treated as *no signal* — never as an incident. Incidents belong to the first `ADMIN_EMAILS` user because these are platform-level signals. Tunables are in [`.env.example`](.env.example).

---

## 🩺 Remediation: what auto-heal really does

Auto-heal used to mark every incident "healed" with generated text. It now only claims what it did:

| Incident | What happens |
|----------|--------------|
| Tagged with a deployment (`[deploy:DEP-…]` — alarm webhooks accept `deployId`) | Real action on the deployment's `orbitron-live-*` container: CPU → double CPUs (max 4), memory → double memory (max 2048 MB), anything else → restart. The incident is resolved **only if the container is verified running afterwards**; otherwise it stays active with the failure recorded |
| Real incident with no target (e.g. a Prometheus platform signal) | Stays **active**; the SRE agent records the recommended runbook and "manual action required" |
| `[Simulated]` demo incident | Resolves with a `[SIMULATED]` label |

Safety ([`remediation.ts`](backend/src/incidents/remediation.ts)): action allow-list, sanitized container name, `execFile` (no shell), hard ceilings, no action when the container does not exist.

---

## 🔐 Security model

| Area | Control |
|------|---------|
| Secrets | `JWT_SECRET` / `ENCRYPTION_KEY` mandatory and ≥ 32 chars in production |
| AuthN | bcrypt hashes, TOTP 2FA with replay protection, signed OAuth `state`, validated DTOs (`class-validator`) on register/login |
| AuthZ | JWT guard on all non-public routes; data scoped by user/org; admin quota only via `ADMIN_EMAILS` |
| Plan changes | Downgrades are free; paid upgrades require Stripe checkout when Stripe is configured, and are blocked in production unless `ALLOW_SELF_SERVICE_PLAN_CHANGE=true` (dev convenience only) |
| Transport | Helmet headers, strict CORS and WebSocket origin allow-list, JWT-authenticated SSE (`/api/logs/stream`) |
| Agents | Tool allow-lists per agent, fail-closed on unknown destructive tools, human approval for production destroy |
| Command execution | Docker and scanner commands use `execFile` with argument arrays, never a shell string |
| Generated HTML | Deployment fields are HTML-escaped before being embedded in the live-container page (stored-XSS guard) |
| Supply chain | CodeQL workflow, Dependabot; `npm audit --omit=dev` is clean for backend and frontend |

Report vulnerabilities privately — see [SECURITY.md](SECURITY.md).

---

## ☁️ Multi-cloud target matrix

| Concept | AWS | GCP | Azure | Kubernetes |
|---------|-----|-----|-------|------------|
| Simple container | App Runner / ECS Fargate | Cloud Run | Container Apps | Deployment + Service |
| Registry | ECR | Artifact Registry | ACR | GHCR / Harbor |
| PostgreSQL | RDS / Aurora Serverless v2 | Cloud SQL | Flexible Server | CloudNativePG |
| Secrets | Secrets Manager | Secret Manager | Key Vault | External Secrets |
| Monitoring | CloudWatch | Cloud Monitoring | Azure Monitor | Prometheus |
| Keyless identity | IAM OIDC role | Workload Identity Federation | Federated Credential | ServiceAccount |

See [docs/cloud-setup/keyless-oidc-guide.md](docs/cloud-setup/keyless-oidc-guide.md) for keyless setup.

---

## 📡 API overview

All routes are under `/api` and need `Authorization: Bearer <JWT>` unless noted. The full, current list is served as OpenAPI 3.1 at `GET /api/openapi.json` and in the dashboard under **OpenAPI**.

| Area | Representative endpoints |
|------|--------------------------|
| Auth | `POST /auth/register`, `POST /auth/login`, `GET /auth/me`, `/auth/2fa/*`, `PUT /auth/plan` (paid plans gated) |
| Agents | `GET /agents`, `POST /agents/custom`, `POST /agents/:id/trigger`, `GET /agents/tools`, `GET /agents/benchmark` |
| Deployments | `POST /deploy`, `GET /deployments`, `GET /deployments/:id/artifacts`, `…/plan-diff`, `…/releases`, `…/github-pr`, `…/nl-mutate`, `…/promote`, `…/rollback`, `…/destroy`, `…/live-container` |
| FinOps | `GET /finops`, `GET /finops/opa-evaluate`, `GET /cost/usage`, `GET /token-usage` |
| SRE | `GET /incidents`, `POST /incidents/webhook/:provider`, `POST /incidents/:id/auto-heal`, `GET /incidents/runbooks` |
| Tenancy | `GET /tenants/me`, `GET /tenants/audit-logs`, `POST /tenants/:id/members` |
| Billing | `GET /billing/plans`, `POST /billing/checkout`, Stripe webhook |
| Ops | `GET /health`, `GET /health/ready`, `GET /metrics`, `GET /logs/stream` (JWT via `?token=`) |

---

## 🧪 Testing & CI

```bash
cd backend
npm test                 # unit tests (auth, engine, agent tools, provisioning, signals, DTOs, escaping)
npx tsc --noEmit && npm run build
```

**Integration tests** run against a real, throw-away PostgreSQL and cover what unit tests with mocks cannot: tenant isolation (deployments, incidents, API keys), the deployment orchestrator's run loop (stage order and hand-off, failure and blocking, FinOps gate, cancellation mid-run; only the LLM call is stubbed), honest auto-heal, auth against real rows, the paid-plan gate, and Stripe webhook signature verification (forged, wrong-secret and tampered payloads are rejected; a correctly signed event updates the org).

```bash
docker run -d --name orbitron-pg-test -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test \
  -e POSTGRES_DB=orbitron_test -p 127.0.0.1:55432:5432 postgres:16-alpine
cd backend
export DATABASE_URL="postgresql://test:test@127.0.0.1:55432/orbitron_test?schema=public"
npx prisma migrate deploy
npm run test:integration
```

The suite **truncates every table**, so it refuses to run unless `DATABASE_URL` is a local database whose URL contains `test`. The tests were mutation-checked: deliberately removing the user scoping from `findOne`/`resolve` or the paid-plan gate makes them fail.

**Migrations:** history is a single generated baseline (`prisma/migrations/20260617000000_baseline`). CI applies it with `prisma migrate deploy` and fails on schema drift (`prisma migrate diff --exit-code`). The container entrypoint runs `migrate deploy` — never `db push` — and adopts a legacy `db push` database as the baseline automatically.

CI (`.github/workflows/ci.yml`) type-checks, runs all unit tests, runs the integration suite against a Postgres service, builds backend and frontend, and a `runner-e2e` job builds the runner and scanner images and exercises them against real Docker (`runner/e2e.js`: real Checkov / Hadolint / `tofu validate` jobs, live container lifecycle, rejected requests, no leftover containers); CD publishes images to GHCR and lints the Helm chart; CodeQL runs on every push.

---

## 🗺️ Roadmap

Highest-value gaps, in order:

1. **Real provisioning** — run `tofu plan` / `apply` in an isolated runner (ephemeral container/job with scoped OIDC credentials) behind the approval gate.
2. **Live pricing** — AWS and Azure are live (above); next: GCP (the Cloud Billing Catalog needs a free API key you create in your own project), then NAT/data-transfer lines.
3. **Runner hardening** — the API holds no Docker socket, scans and LocalStack provisioning run as locked-down jobs, and providers come from a read-only mirror; for real clouds the remaining piece is scoped OIDC credentials injected into the job.
4. **Cloud-side incidents** — Prometheus signals and container remediation are real; add CloudWatch / Cloud Monitoring ingestion and remediation of cloud resources (via the approval-gated provisioning runner).
5. **Test depth** — frontend tests and Cypress E2E in CI (backend integration coverage includes tenant isolation, auth, Stripe webhooks and the orchestrator loop).

The long-form plan (Turkish) is in [ORBITRON_MASTER_PLAN.md](ORBITRON_MASTER_PLAN.md); current status is tracked in [ORBITRON_PRODUCTION_PLAN.md](ORBITRON_PRODUCTION_PLAN.md).

---

## 📚 Documentation

- [Architecture](docs/architecture.md) · [Getting started](docs/getting-started.md) · [ADRs](docs/adr)
- [Keyless OIDC guide](docs/cloud-setup/keyless-oidc-guide.md)
- [Product overview](ORBITRON_PRODUCT_OVERVIEW.md) · [Master plan](ORBITRON_MASTER_PLAN.md) · [Production status](ORBITRON_PRODUCTION_PLAN.md)
- [Wiki portal](docs/wiki/Wiki.md)
- [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md)

## 📄 License

See [LICENSE](LICENSE).
