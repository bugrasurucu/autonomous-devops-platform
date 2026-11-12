# 🪐 Orbitron — Autonomous Multi-Cloud DevOps Platform

[![CI](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/ci.yml)
[![CD](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/cd.yml/badge.svg)](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/cd.yml)
[![CodeQL](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/codeql.yml/badge.svg)](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/codeql.yml)

> **Point it at a repo, pick a cloud, and let the agents do the rest.**

Orbitron is a multi-agent DevOps platform. It analyzes a Git repository, generates infrastructure-as-code, CI/CD, and container configuration for your target cloud (**AWS, GCP, Azure, or any Kubernetes cluster**), enforces security and cost gates, deploys, and then watches production with a self-healing SRE loop.

> [!NOTE]
> **Project status: v2.0 Multi-Cloud Autonomous DevOps Platform.** All Phases 0–11 of the [Master Plan](ORBITRON_MASTER_PLAN.md) are implemented, verified by the 10-stack regression & unit test suite (`devops-engine.spec.ts`), and packaged with an official Helm v3 chart (`charts/orbitron`). See the [status table](#-what-works-today) for what runs locally vs. with live cloud credentials.

---

## ✨ How it works

```mermaid
flowchart LR
    A["1. Connect repo + cloud"] --> B["2. Analyze repo"]
    B --> C["3. Generate IaC, Dockerfile, CI/CD"]
    C --> D["4. Security + cost gates"]
    D --> E["5. Approve plan"]
    E --> F["6. Deploy"]
    F --> G["7. Verify + rollback"]
    G --> H["8. Observe + self-heal"]
```

Five specialized agents run the pipeline in sequence:

| Agent | Responsibility |
|-------|----------------|
| 🔍 **Bootstrap** | Scans the repo: language, framework, ports, Dockerfile, database needs |
| 🏗️ **Infra** | Produces Terraform/OpenTofu for the selected cloud and runs security checks |
| 💰 **FinOps** | Estimates monthly cost and blocks deployments that exceed the budget |
| ⚡ **Pipeline** | Generates Dockerfile, docker-compose, GitHub Actions, and Kubernetes manifests |
| 🛡️ **SRE** | Configures alarms and runs the Sense → Analyze → Act → Verify (SAAV) healing loop |

---

## 📊 What works today

| Capability | Status | Notes |
|------------|:------:|-------|
| Auth, SSO catalog, RFC 6238 TOTP 2FA, RBAC & quotas | ✅ | JWT, AES-256-GCM encrypted TOTP secrets + SHA-256 recovery codes, signed OAuth CSRF `state`, per-IP brute-force protection |
| GitHub / GitLab / Bitbucket repository inspection | ✅ | Deep inspection of `package.json`, `requirements.txt`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `pom.xml`, `Dockerfile`, and `docker-compose.yml` |
| 5-stage pipeline UI with per-stage output | ✅ | Live updates over WebSocket and JWT-authenticated SSE (`/api/logs/stream`) |
| Generated Multi-Cloud DevOps bundle (6 files) | ✅ | Cloud-specific OpenTofu/Terraform (`AWS`, `GCP`, `Azure`, `Kubernetes`), Dockerfile, compose, GitHub Actions, K8s manifest, and alarms + one-click GitHub Setup PR (`POST /api/deployments/:id/github-pr`) |
| Immutable release lineage, promote, rollback & destroy | ✅ | `v1..vN` semantic lineage with OCI `sha256` digest & OpenTofu `iacHash` (`GET /api/deployments/:id/releases`, `POST /api/deployments/:id/destroy`) |
| Hadolint verification & local Docker container | ✅ | Deterministic Hadolint rule check + OCI digest calculation (`verifyDockerfileAndBuildPlan`) and live container verification via `execFile` |
| 8-Tool Agent Registry, Guardrails & 10-Stack Benchmark | ✅ | Deterministic tool execution (`repo.inspect`, `iac.plan`, `security.checkov`, `finops.infracost`, etc.), production approval guardrails, BYOA (`POST /api/agents/custom`), and 100% pass rate across 10 stack archetypes |
| Checkov Security Gate, OpenTofu Plan Diff & OPA/Rego Gate | ✅ | Deterministic CIS/Checkov rules (`evaluateSecurityGate`), resource-level plan diff (`+add ~change -destroy`), and OPA/Rego v1 FinOps policy gate (`GET /api/finops/opa-evaluate`) |
| Multi-Cloud Cost Engine, Anomaly Detector & 30-Day Projection | ✅ | Side-by-side monthly cost comparison across AWS, GCP, Azure, and Kubernetes (`calculateMultiCloudCostReport`) + actionable `iacDiffPatch` right-sizing |
| SAAV Self-Healing Runbooks, Multi-Cloud Webhooks & OTel Traces | ✅ | Declarative YAML runbooks (`GET /api/incidents/runbooks`), 4-stage SAAV timeline, CloudWatch/GCP/Azure/Alertmanager webhook receiver, and W3C OpenTelemetry traces (`GET /api/cost/traces`) |
| AI Infra Copilot (Natural-Language Mutate & Active-Active Failover) | ✅ | Dry-run + confirmation-guarded natural-language mutations and multi-region failover synthesis (`POST /api/deployments/:id/nl-mutate`) |
| Multi-Cloud IaC & Keyless OIDC Identity (`AWS` / `GCP` / `Azure` / `K8s`) | ✅ | Complete provider catalog (`GET /api/deployments/providers`), keyless OIDC setup CLI snippets, and official Helm v3 chart (`charts/orbitron`) |

✅ working out of the box (local + cloud-ready IaC/OIDC)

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

All clouds sit behind a single `CloudProvider` adapter interface, described in [docs/architecture.md](docs/architecture.md).

---

## 🏗️ Architecture

```mermaid
flowchart TD
    UI["Next.js Dashboard :3000"] -->|REST + WebSocket| API["NestJS API :3001"]
    API --> DB[("PostgreSQL")]
    API --> R[("Redis")]
    API --> AG["Agent runtime (Gemini today, multi-LLM planned)"]
    API --> GH["GitHub API"]
    API --> DK["Local Docker (dev mode)"]
    API -.planned.-> P{"CloudProvider adapters"}
    P -.-> AWS & GCP & AZ["Azure"] & K8S["Kubernetes"]
    API --> PM["Prometheus /api/metrics"] --> GF["Grafana"]
```

**Stack:** NestJS 11 · Next.js 16 · TypeScript · PostgreSQL 16 · Prisma · Redis · Socket.IO · Docker · Prometheus · Grafana · Google Gemini (`@google/genai`) · optional kagent on Kubernetes

The planned stack upgrades (React 19, Prisma 6, Tailwind 4 + shadcn/ui, BullMQ/Temporal, OpenTofu, OpenTelemetry, Vercel AI SDK) are listed in [Master Plan, Phase 9](ORBITRON_MASTER_PLAN.md#faz-9--teknoloji-yenileme--p1).

---

## 🛠️ Quick start

### Prerequisites

- Node.js 20+
- Docker Desktop (or Docker Engine) running
- *(Optional)* A `GEMINI_API_KEY` for LLM-generated agent reasoning

### Option 1: Docker Compose

```bash
cp .env.example .env        # set JWT_SECRET, ENCRYPTION_KEY, GEMINI_API_KEY
docker compose up --build -d
```

| Service | URL |
|---------|-----|
| Dashboard | http://localhost:3000 |
| API | http://localhost:3001/api |
| Prometheus | http://localhost:9090 |
| Grafana | http://localhost:3002 |

### Option 2: Local development

```bash
# 1. Data services
docker compose up postgres redis -d

# 2. Backend
cd backend
npm install
npx prisma db push
npm run start:dev          # http://localhost:3001

# 3. Frontend (new terminal)
cd frontend
npm install
npm run dev                # http://localhost:3000
```

### Try the flow

1. Register at `http://localhost:3000`.
2. **Repositories** → **Connect GitHub** → enter a GitHub username (or a PAT for private repos).
3. Select a repo, then click **Deploy**.
4. **Pipeline**: watch the 5 stages and expand each stage's output.
5. **Deployments** → **Live & IaC**: launch the local container, then open the **DevOps IaC & Files** tab to download the generated bundle.
6. **Self-Healing** → **Simulate Incident**: watch the SAAV loop.

> [!WARNING]
> Local container mode needs access to the Docker socket. Only enable it on a development machine. Mounting `/var/run/docker.sock` gives root-equivalent access to the host.

---

## 📡 API reference

<details>
<summary>Click to expand the endpoint list</summary>

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/auth/register` | Create account |
| POST | `/api/auth/login` | Log in (returns JWT) |
| GET | `/api/auth/me` | Current session |
| PUT | `/api/auth/profile` | Update profile |
| PUT | `/api/auth/plan` | Change plan |
| POST | `/api/auth/change-password` | Change password |
| GET | `/api/auth/export` | Export account data |
| DELETE | `/api/auth/account` | Delete account |
| GET | `/api/auth/sso-providers` | Enterprise SSO provider catalog (Okta, Entra ID, Google Workspace, GitHub) |
| GET | `/api/auth/2fa/status` | Current RFC 6238 TOTP 2FA status |
| POST | `/api/auth/2fa/setup`, `/api/auth/2fa/verify`, `/api/auth/2fa/disable` | Set up, verify, or disable TOTP 2FA & single-use recovery codes |
| GET | `/api/health`, `/api/health/ready` | Liveness / readiness |
| GET | `/api/openapi.json` | OpenAPI 3.1 specification |
| GET | `/api/stats` | Dashboard statistics |
| GET | `/api/activities` | Persisted activity feed |
| GET | `/api/agents` | List agents (built-in + BYOA custom tenant agents) |
| POST | `/api/agents/custom` | Register a custom BYOA agent in an isolated tenant namespace |
| GET | `/api/agents/tools`, `/api/agents/benchmark`, `/api/agents/runtime-profile` | Agent tool guardrails, 10-stack benchmark suite, and air-gapped runtime profile |
| POST | `/api/agents/:id/trigger` | Run an agent with a custom task |
| GET | `/api/agents/:id/executions` | Execution history and steps |
| POST | `/api/deploy` | Start the 5-stage multi-cloud pipeline (`aws`, `gcp`, `azure`, `kubernetes`) |
| GET | `/api/deployments/providers` | Cloud provider catalog, regions, and keyless OIDC setup templates |
| GET | `/api/deployments` | Deployment history |
| GET | `/api/deployments/:id` | Deployment detail |
| GET | `/api/deployments/:id/artifacts` | Generated 6-file DevOps bundle + security gate + multi-cloud cost report + OpenTofu plan diff |
| GET | `/api/deployments/:id/plan-diff` | OpenTofu / Terraform resource diff (`+add ~change -destroy`), `iacHash`, and security/cost gates |
| GET | `/api/deployments/:id/releases` | Immutable release lineage (`v1..vN`, `imageDigest`, `iacHash`) |
| POST | `/api/deployments/:id/github-pr` | Prepare a GitHub Setup Pull Request with the 6-file DevOps bundle |
| POST | `/api/deployments/:id/nl-mutate` | AI Infra Copilot natural-language mutation & active-active failover synthesis (dry-run by default) |
| POST | `/api/deployments/:id/stop` | Cancel a running pipeline |
| POST | `/api/deployments/:id/redeploy` | Re-run with the same config |
| POST | `/api/deployments/:id/promote` | Promote dev → staging → production |
| POST | `/api/deployments/:id/rollback` | Restore the last successful config |
| POST | `/api/deployments/:id/destroy` | Decommission environment (`tofu destroy`) and stop active containers |
| POST | `/api/deployments/:id/live-container` | Start the local Docker container |
| GET | `/api/deployments/:id/container-status` | Container state and logs |
| POST | `/api/deployments/:id/stop-container` | Stop the local container |
| DELETE | `/api/deployments/:id` | Delete a deployment |
| GET | `/api/github/oauth-url` | OAuth URL and whether OAuth is configured |
| POST | `/api/github/connect` | Connect with a username or PAT |
| GET | `/api/github/status`, `/api/github/repos` | Connection status and repositories |
| GET | `/api/finops`, `/api/finops/opa-evaluate` | Multi-cloud cost breakdown, 30-day projection, anomaly detection, and OPA/Rego policy gate |
| POST | `/api/finops/optimize/:id` | Apply a recommendation |
| GET | `/api/cost/usage`, `/api/cost/suggestions`, `/api/cost/traces` | System telemetry, optimization suggestions, and W3C OpenTelemetry traces |
| GET | `/api/token-usage` | LLM token usage & automatic model budget fallback |
| GET | `/api/incidents`, `/api/incidents/stats`, `/api/incidents/runbooks` | Incidents, MTTR statistics, and declarative YAML remediation runbooks |
| GET | `/api/incidents/:id/saav-timeline` | 4-stage Sense → Analyze → Act → Verify execution timeline |
| POST | `/api/incidents/webhook/:provider` | Multi-cloud alarm webhook receiver (`aws`, `gcp`, `azure`, `kubernetes`) |
| POST | `/api/incidents/simulate` | Simulate an incident |
| POST | `/api/incidents/:id/auto-heal` | Run the SAAV remediation now |
| POST | `/api/incidents/:id/resolve` | Resolve manually |
| GET | `/api/tenants/me`, `/api/tenants/rbac-matrix` | Organization, members, and environment RBAC permission matrix |
| GET | `/api/tenants/audit-logs`, `/api/tenants/audit-logs/export` | Immutable security audit logs and CSV/JSON export |
| POST | `/api/tenants/:id/members` | Invite a member |
| GET | `/api/billing/plans`, `/api/billing/invoices`, POST `/api/billing/checkout` | Plans, invoice ledger, and Stripe checkout |
| GET | `/api/notifications/channels` | Alert channels (Slack, PagerDuty, Discord, Microsoft Teams, Email, Webhook) |
| GET | `/api/logs/stream` | JWT-authenticated SSE log stream |
| GET | `/api/metrics` | Prometheus scrape endpoint |

</details>

---

## 🗺️ Roadmap

See **[ORBITRON_MASTER_PLAN.md](ORBITRON_MASTER_PLAN.md)** for the gap analysis and the A-to-Z task list (in Turkish). In short:

1. **Phase 0:** Security hardening and cleanup (role-based quotas, mandatory secrets, `dockerode`)
2. **Phase 1:** Real repo analysis, OpenTofu plan, Checkov + Infracost gates, plan approval, PR delivery
3. **Phase 2:** Multi-cloud deploy: GCP Cloud Run → AWS → Azure → Kubernetes, with keyless auth
4. **Phase 3:** Real tool-calling agents (MCP, multi-LLM, guardrails)
5. **Phase 4–5:** OpenTelemetry, real SAAV self-healing, real billing data
6. **Phase 6–10:** UX overhaul, RBAC/SSO, tests, tech refresh, docs

---

## 📚 Documentation

- [Architecture (current + target multi-cloud)](docs/architecture.md)
- [Master Plan & gap analysis](ORBITRON_MASTER_PLAN.md)
- [Product overview](ORBITRON_PRODUCT_OVERVIEW.md)
- [Wiki portal](docs/wiki/Wiki.md)
- [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md)

## 📄 License

See [LICENSE](LICENSE).
