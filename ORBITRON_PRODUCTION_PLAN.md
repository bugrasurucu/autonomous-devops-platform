# Orbitron: Production Readiness Status

Honest, current status of what is production-ready and what is not. Update this file whenever a row changes. The README's [maturity levels](README.md#-maturity-levels) use the same vocabulary.

_Last reviewed: 2026-12-17_

## ✅ Done

### Security hardening
- `JWT_SECRET` / `ENCRYPTION_KEY` mandatory (≥ 32 chars) in production; `docker-compose.prod.yml` fails fast without them
- Docker socket removed from the API container and image; live containers and incident remediation go through the narrow, token-protected `runner/` service (fixed image, name/port/resource allow-list, tested); `tofu validate`, Checkov, Hadolint and LocalStack `plan/apply/destroy` run as ephemeral, locked-down jobs there (state in a per-deployment volume, endpoint/network fixed by the runner), with providers served from a read-only, runner-filled mirror (non-root, read-only, no capabilities, no network except provider download)
- Strict CORS and WebSocket origin allow-list (`FRONTEND_URL`); no more allow-all fallback
- JWT-authenticated SSE log stream; TOTP 2FA with replay protection; signed OAuth `state`
- Admin/unlimited quota only through `ADMIN_EMAILS` (exact match) — no name/e-mail substring checks
- Paid plan upgrades gated behind Stripe when configured
- Docker and scanner commands use `execFile` (no shell); live containers bind to `127.0.0.1`
- Deployment fields HTML-escaped in the generated live-container page (stored-XSS guard)
- Validated DTOs for register/login; backend and frontend `npm audit --omit=dev` report 0 vulnerabilities

### Platform
- Multi-tenancy, RBAC, audit log, rate limiting (Redis with in-memory fallback)
- Five-agent pipeline with tool guardrails, BYOA agents, retries/cancellation in the orchestrator; orchestrator run loop covered by real-Postgres integration tests (stage hand-off, failure, FinOps gate, mid-run cancellation)
- Real scanner execution (OpenTofu/Terraform validate, Checkov, Hadolint) when installed, with explicit `REAL` / `NOT RUN` reporting
- Real `tofu plan/apply/destroy` against free LocalStack (`PROVISION_MODE=localstack`), approval-gated, verified end-to-end
- Real incident detection from Prometheus (`SIGNALS_ENABLED=true`), debounced and verified against a real Prometheus
- Prisma history repaired: two migrations contained pasted error output and `migrate deploy` failed from scratch. Replaced with one generated baseline; CI checks drift; the container no longer runs `db push --accept-data-loss`
- Integration tests on real PostgreSQL (22 tests), mutation-checked
- Honest auto-heal: real, verified remediation for Orbitron-run containers; targetless incidents stay open; demo incidents labelled
- Production image built and smoke-tested against Postgres (migrations applied, health ready, DTO/auth/SSE/CORS/plan-gate/secret-refusal behave)
- Measured step durations (no random timings)
- Health (`/api/health`, `/api/health/ready`), Prometheus metrics, Docker/Helm packaging, CI/CD, CodeQL

## 🔲 Remaining

| Priority | Item | Why it matters |
|:--:|------|----------------|
| P0 | Provisioning against a **real** cloud account (isolated runner, scoped OIDC credentials, approval gate) | Real `tofu plan/apply/destroy` works against LocalStack only |
| P1 | Live pricing for GCP (Cloud Billing Catalog, needs a user-created API key); NAT/data-transfer lines | AWS and Azure compute/DB/registry are live (public price APIs, no key); GCP and Kubernetes still use the static model |
| P1 | Cloud-side incident signals and remediation of cloud resources | Prometheus detection and local-container remediation are real; CloudWatch/Cloud Monitoring ingestion and cloud-resource remediation are not |
| P2 | PagerDuty / Opsgenie production alert wiring | Channel catalog exists, delivery untested |
