# 🪐 Orbitron: Multi-Cloud Autonomous DevOps Platform — Product Overview

> **See [`ORBITRON_MASTER_PLAN.md`](./ORBITRON_MASTER_PLAN.md) for the complete A-to-Z architectural audit, gap analysis, and multi-cloud roadmap.**

**Orbitron** is an autonomous, multi-cloud DevOps Control Plane powered by specialized AI agents. It enables engineering teams to analyze repositories, generate cloud-native Infrastructure-as-Code (AWS, GCP, Azure, Kubernetes), run CI/CD pipelines, optimize cloud costs (FinOps), and self-heal production incidents (SAAV) from a unified dashboard.

*"Ship Infrastructure, Not YAML."*

---

## 🛠 Technology Stack & Architecture

### 1. Multi-Cloud Infrastructure Synthesis (AWS, GCP, Azure, Kubernetes)
* **Supported Clouds:**
  * **AWS:** ECS Fargate, RDS PostgreSQL, ALB, ECR, CloudWatch (`hashicorp/aws`)
  * **Google Cloud (GCP):** Cloud Run v2, Cloud SQL, Artifact Registry, Cloud Monitoring (`hashicorp/google`)
  * **Microsoft Azure:** Azure Container Apps, Azure Database for PostgreSQL Flexible Server, ACR, Azure Monitor (`hashicorp/azurerm`)
  * **Kubernetes (Any Cluster):** Deployment, Service, Ingress, HorizontalPodAutoscaler (`k8s/manifest.yaml`)
  * **Local Docker Runtime:** Live container spawning on ports `4500–4899` via the narrow `runner` service (only component with the Docker socket)

### 2. 5-Stage Autonomous Agent Fleet + Custom BYOA Agents
1. **Auto-Bootstrap Agent (`bootstrap-agent`):** Inspects GitHub/GitLab/Bitbucket repositories to detect languages, frameworks, databases, and Dockerfiles.
2. **Infra Agent (`infra-agent`):** Synthesizes the 6-file Production DevOps Bundle, computes OpenTofu plan diffs, runs Checkov CIS security scans, and enforces `cloud.destroy` HITL guardrails.
3. **FinOps Agent (`finops-agent`):** Computes 4-cloud cost breakdowns, evaluates OPA/Rego budget gates, detects anomalies, and applies one-click architectural cost optimizations (`POST /api/finops/optimize/:id`).
4. **Pipeline Agent (`pipeline-agent`):** Synthesizes OIDC-hardened GitHub Actions workflows, verifies Hadolint/OCI digests, prepares GitHub Setup PRs, and manages release promotion/rollback.
5. **SRE Agent (`sre-agent`):** Executes declarative YAML **SAAV (`Sense → Analyze → Act → Verify`)** remediation runbooks (`cloud.metrics`, `cloud.scale`, `deploy.rollback`) for autonomous incident healing (`POST /api/incidents/:id/auto-heal`).
6. **Custom BYOA Agents (`custom-*`):** Tenant-isolated custom agents persisted in PostgreSQL with non-destructive tool guardrail policies (`POST /api/agents/custom`, `POST /api/agents/:id/invoke-tool`).

### 3. Frontend & Developer Console (`frontend/`)
* **Technology:** Next.js App Router (TypeScript), Socket.IO real-time telemetry, Recharts observability widgets.
* **Key Capabilities:**
  * Multi-Cloud Provider & Region selector in deployment modals
  * Interactive 6-file DevOps IaC & CI/CD Bundle viewer and downloader
  * Real-time WebSocket terminal log streaming & pipeline stage inspector
  * GitHub connection via OAuth, Personal Access Token (PAT), or zero-config GitHub Username lookup
  * Interactive Kubernetes topology visualizer & pod replica scaler

### 4. Backend Control Plane (`backend/`)
* **Technology:** NestJS 11, Prisma ORM, PostgreSQL 16, Redis 7, Multi-LLM Bridge (`Gemini`, `OpenAI`, `Anthropic`, `Ollama`).
* **Key Capabilities:**
  * Persistent activity event log (`Activity` model + `@OnEvent('activity.new')`)
  * Real Docker container status & log inspection (`GET /api/deployments/:id/container-status`)
  * Multi-cloud Terraform & CI/CD template generator tailored to each repository's detected stack

---

## 🗺️ Strategic Roadmap Summary

For the detailed 11-phase engineering checklist, security remediation plan, and `CloudProvider` adapter specifications, consult [`ORBITRON_MASTER_PLAN.md`](./ORBITRON_MASTER_PLAN.md).
