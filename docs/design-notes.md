# Design notes

Why Orbitron is built the way it is, what was taken out, and what is deliberately left for later. The pipeline described in these pages is built and verified end to end, in CI and against real Docker (December 2026).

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

## Rules that hold everywhere

The stages themselves are described in [The pipeline](pipeline.md). These rules came out of the audit above:

- The bundle is generated once per deployment and stored with it. Scans, plan, apply, the pull request and the console all use those same files.
- Every check records whether it ran, whether it passed, a summary and the tool's raw output. Nothing is appended that a tool did not produce.
- A failed stage stops the run and is recorded as failed. The stages after it are shown as not run, never as passed.
- The model is optional. With one, an agent reviews the real stage results and its token use is recorded from the provider's response. Without one, summaries are built from the results and no tokens are charged.
- Agent tool calls use a real loop: the model asks for a tool, the tool runs, the model sees the output, up to a step limit.
- Recovery after a release is verified with a probe after every attempt, and recorded as it happened.

## Removed

- kagent bridge, `k8s/` kagent CRDs, `mcp_config.json`, `.well-known/agent.json`: no working integration behind them
- Python `orchestrator/`, `.agent/`, `templates/`, `policies/`, `infrastructure/lambda`, `test_endpoints.sh`: unused
- FinOps "optimizations", scaling actions, traces, synthetic metrics, the benchmark suite, simulated incidents, container chat, natural-language mutation
- `SystemMetrics` and `ScalingEvent` tables, and the duplicate pricing tiers in `cost-monitor`
- `@willsoto/nestjs-prometheus`: its release for Nest 12 moves to another metrics client. A short controller serves the `prom-client` registry at `/api/metrics` instead, so metric names, dashboards and the incident rules stay the same
- `ts-node`, `tsconfig-paths` and a `test:e2e` script for a Jest configuration that no longer existed
- Tailwind CSS, its configuration and its PostCSS setup: the console used none of its utility classes, only its element reset, which is now `frontend/src/app/reset.css`. Tailwind had also matched the class `outline` on the landing page's secondary buttons and drawn a 3 px ring around them

## Technology

| Area | Before | After | Note |
|------|--------|-------|------|
| Node.js | 20 (end of life April 2026) | 24 LTS | Dockerfiles, CI, `engines` |
| React | 18 | 19 | Next.js 16 supports both; 19 is the target |
| Next.js | 16.2 | 16.5 | `next lint` no longer exists; ESLint runs directly |
| Prisma | 5 | 7 | The client is generated into the source tree and talks to PostgreSQL through node-postgres. The CLI moved to its own `migrate` image: the API image went from about 550 MB to 355 MB uncompressed |
| NestJS, TypeScript | 11, 5.x | 12, 6.0 | Nest 12 ships as ES modules. The API stays CommonJS and loads them with Node's `require(esm)`; Jest does the same with `--experimental-vm-modules`, which is why the tests need Node 24.9 or later |
| Unused packages | `crypto-js`, `uuid`, `@types/amqplib`, `@kubernetes/client-node`, `concurrently` | removed | Node `crypto` covers both |
| Generated workflow | `actions/*@v4`, `@master` refs | actions pinned to commits, OIDC, least-privilege `permissions`, SBOM, Trivy | |
| Model calls | one temperature for every provider | settings per model family | Current Claude and OpenAI models reject a sampling temperature; Gemini 3 takes a thinking level and bills its thinking as output. Overload is retried within the deadline, and a review falls back to the provider's quickest model |
| Images | built in CD without provenance | SBOM, provenance and a keyless cosign signature per image | |
| Helm chart | two replicas, missing configuration, a deny-all policy | one API replica, an existing Secret, per-component network policies | Linted and checked against the Kubernetes schemas in CI |

### Deferred on purpose

| Upgrade | Why not now |
|---------|-------------|
| Prisma 8 | Still a release candidate. The CLI, the client and the pg adapter move together once it is released |
| TypeScript 7 | Released (7.1), but typescript-eslint, ts-jest, eslint-config-next and the Nest schematics accept TypeScript up to 6.0 |
| ESLint 10 in the console | The React, import and accessibility plugins that eslint-config-next uses accept ESLint up to 9. The API is on ESLint 10 |
| `@types/node` above 24 | Type definitions follow the Node.js line the images run, which is 24 LTS |

### Observed with Gemini

Pipeline reviews were run against the Gemini API with the review settings. Gemini 3.5 Flash at thinking level `low` answered in five to seven seconds when it answered, with more thinking tokens than answer tokens, which is why both are counted. In the same hour it also answered `503 high demand`, ran past the deadline, or answered `429` once the free daily quota was spent. Gemini 3.5 Flash-Lite answered each time in one to two seconds. That is what the retries and the fallback are for: with both, every stage review came back, and the console says when Flash-Lite wrote it. Flash-Lite is the Gemini default for the same reason; Flash can still be chosen for an agent on the Agents page.

## Not in scope yet

- Apply in Google Cloud and Azure accounts. [AWS](aws-accounts.md) is built, with short-lived OIDC credentials for the runner's job, but has not been run against AWS itself
- Google Cloud live prices checked against the real catalog (the matching is tested on sample responses; the catalog needs an API key created by the operator)
