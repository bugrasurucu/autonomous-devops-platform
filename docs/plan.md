# Plan: one honest, end-to-end pipeline

Status: the pipeline below is built and verified end to end (December 2026). This document replaced the earlier master and production plans, which were removed.

## Why

An audit of the code found that much of what the product showed was produced by templates rather than by tools:

| Finding | Where | Effect |
|---------|-------|--------|
| Stage output had fixed text appended, such as "Checkov: 24 Passed, 0 Failed" and "-28% savings" | `deployments.service.ts` `formatStageArtifact` | Every deployment reported a clean scan, whatever ran |
| Scans and plans ran on built-in sample files, not on the deployment's own bundle | `agent-tools.registry.ts` `buildSampleArtifacts` | `REAL` results described files the user never saw |
| The bundle shown to the user was regenerated on every request and differed from what was scanned | `getGeneratedArtifacts` | No single source of truth |
| A failed agent stage was recorded as completed | `runOrchestration` ignores `status: 'failed'` | Failed runs reported success |
| The FinOps gate only checked `budget < 15`, not cost against budget | `runOrchestration` | Over-budget deployments passed |
| Applying a FinOps "optimization" multiplied stored deployment costs by 0.82 | `finops.service.ts` | Historical records were altered |
| Scaling actions, traces, metrics and rollback output were canned | `cost-monitor`, `cloud.scale`, `deploy.rollback`, `cloud.metrics` | Fabricated telemetry |
| The repo analyzer returned a NestJS + Postgres stack whenever analysis failed | `deepInspectGitHubRepository` fallback | Wrong infrastructure for real repos |
| The LLM wrote its "observations" before any tool ran; kagent mode faked progress | `kagent-bridge.service.ts` | Agent traces were not traces |
| Token usage was charged with fixed estimates when no model ran | `invokeMockData` | Budgets consumed by nothing |
| The preview container served a placeholder page with a canned chat bot | `spinUpRealContainer` | "Deploy" did not run the user's code |
| Every organization owner had unlimited deployments | `create()` quota check | Plan limits were not enforced |

## Target

```
Analyze → Infrastructure → Pipeline → Cost gate → Approval → Apply → Release → Observe
```

| Stage | Agent | Real work | Gate |
|-------|-------|-----------|------|
| Analyze | bootstrap | Read the repo through the GitHub, GitLab or Bitbucket API (with the user's token when connected). Detect runtime, framework, port, package manager, databases | Fails if the repo cannot be read. No invented stack |
| Infrastructure | infra | Generate OpenTofu for the target cloud. `tofu validate`, Checkov, and `tofu plan` against LocalStack when enabled | Fails on invalid IaC. Production fails on Checkov findings |
| Pipeline | pipeline | Generate Dockerfile (only when the repo has none), `.dockerignore`, GitHub Actions workflow with OIDC and pinned actions. Hadolint | Fails on Hadolint errors |
| Cost gate | finops | Price the plan (live AWS and Azure prices when enabled) | Fails when the monthly total exceeds the budget |
| Approval | person | Production deployments stop here until someone approves | Reject ends the run |
| Apply | infra | `tofu apply` against LocalStack when enabled, otherwise `NOT RUN` | Fails if apply fails |
| Release | pipeline | Runner downloads the source, builds the image, runs it with limits, probes it over HTTP | Fails if the build fails or the app does not answer |
| Observe | sre | Register the release with the health watcher | |

Rules that hold everywhere:

- The bundle is generated once per deployment and stored with it. Scans, plan, apply, the pull request and the UI all use those same files.
- Every check records `executed`, `ok`, a summary and the raw output. Nothing is appended that a tool did not produce.
- The LLM is optional. When configured, an agent reviews the real stage results and writes a short assessment; its token usage is recorded from the provider's response. Without a model, summaries are built from the results and no tokens are charged.
- Agent tool calls use a real loop: the model asks for a tool, the tool runs, the model sees the output, and so on, up to a step limit.

## Self-healing

- A watcher checks every released container every 30 seconds: running state and an HTTP probe.
- Two consecutive failures open an incident tagged with the deployment. The watcher restarts the container, or raises its memory limit after an out-of-memory kill, then rolls back to the last healthy image if that did not help. Each attempt is verified with a probe and recorded as it happened.
- Rollback runs the image of the previous successful release of the same deployment. The last ten releases are remembered.

## Removed

- kagent bridge, `k8s/` kagent CRDs, `mcp_config.json`, `.well-known/agent.json`: no working integration behind them
- Python `orchestrator/`, `.agent/`, `templates/`, `policies/`, `infrastructure/lambda`, `test_endpoints.sh`: unused
- FinOps "optimizations", scaling actions, traces, synthetic metrics, the benchmark suite, simulated incidents, container chat, natural-language mutation
- `SystemMetrics` and `ScalingEvent` tables, and the duplicate pricing tiers in `cost-monitor`

## Technology

| Area | Before | After | Note |
|------|--------|-------|------|
| Node.js | 20 (end of life April 2026) | 24 LTS | Dockerfiles, CI, `engines` |
| React | 18 | 19 | Next.js 16 supports both; 19 is the target |
| Next.js | 16.2 | 16.5 | `next lint` no longer exists; ESLint runs directly |
| Prisma | 5 | 6 | Prisma 7 needs driver adapters and a new generator; deferred |
| NestJS, TypeScript | 11, 5.x | unchanged | NestJS 12 and TypeScript 7 are major migrations; deferred |
| Unused packages | `crypto-js`, `uuid`, `@types/amqplib`, `@kubernetes/client-node`, `concurrently` | removed | Node `crypto` covers both |
| Generated workflow | `actions/*@v4`, `@master` refs | actions pinned to commits, OIDC, least-privilege `permissions`, SBOM, Trivy | |
| Model calls | one temperature for every provider | settings per model family | Current Claude and OpenAI models reject a sampling temperature; Gemini 3 takes a thinking level. Reviews ask for little reasoning and give up after 45 seconds |
| Images | built in CD without provenance | SBOM, provenance and a keyless cosign signature per image | |
| Helm chart | two replicas, missing configuration, a deny-all policy | one API replica, an existing Secret, per-component network policies | Linted and checked against the Kubernetes schemas in CI |

### Deferred on purpose

| Upgrade | Why not now |
|---------|-------------|
| NestJS 12 | It ships as ES modules only. Moving the API, Jest and the Prisma client to ESM is a migration of its own with no user-facing gain yet |
| Prisma 7 | Needs driver adapters and the new generator; the query engine change deserves its own measured change |
| TypeScript 7 | The native compiler is new; wait until NestJS and ts-jest support it |
| Tailwind 4 | The console uses few utilities on top of its own CSS; the move would be churn |

### Not verified

- Gemini 3 `thinkingLevel` is sent as documented, but during testing the Gemini API answered `503 high demand`, so a full review with it was not observed. Claude and the fallback paths were.

## Not in scope yet

- Apply to real cloud accounts (needs scoped OIDC credentials injected into runner jobs)
- GCP live prices (the Cloud Billing Catalog needs an API key created by the operator)
- Kubernetes release target (the bundle includes manifests; the runner releases to Docker)
