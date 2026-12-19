# What is real

A DevOps tool that quietly simulates things is worse than none. This is every capability and its status today. The landing page shows the same table in short.

| Capability | Status | Notes |
|------------|--------|-------|
| Accounts, JWT, TOTP 2FA, rate limits, audit log | Real | bcrypt, 2FA with recovery codes, signed OAuth `state`. Audit entries never contain passwords, tokens or keys |
| Repository analysis | Real | GitHub, GitLab and Bitbucket, private repositories through your GitHub connection. One folder of a monorepo can be deployed on its own |
| `tofu validate`, Checkov, Hadolint | Real with the runner | Jobs with no network (validate uses a read-only provider mirror), dropped capabilities, read-only root |
| Build, run, probe, restart, rollback | Real with the runner | Needs a Docker host. Apps get ports 4500 to 4899. CI deploys `examples/node-service` from the console on every change |
| Releases to Kubernetes | Real with the runner and a cluster | The Kubernetes target's generated manifests, applied to a cluster you give the runner. Without one, it runs as a container and the release says so. CI releases to a kind cluster on every change |
| Release watcher and incidents | Real | Plus an Alertmanager webhook and optional Prometheus rules |
| `tofu plan` and `apply` | Real against LocalStack | Opt in on the API and on the runner. `apply` and `destroy` need approval on both |
| AWS and Azure prices | Real when `LIVE_PRICING` is set | Public price lists, no account. Cached for 24 hours |
| Google Cloud and Kubernetes prices | Estimate | A fixed price model, labelled as such |
| Agent reviews and tool runs | Real with a model key | Gemini, Claude, OpenAI or a local Ollama model. Token use comes from the provider's response |
| Notifications | Real | Slack, webhook, email and PagerDuty (with matching resolve) |
| Plans and billing | Real with Stripe | Without Stripe, plan changes are local and allowed outside production |
| Apply to real cloud accounts | Planned | The generated workflow does this from your own repository; Orbitron itself does not yet |

## Prices

AWS and Azure lines come from each cloud's public price list when `LIVE_PRICING` names them (`aws`, `azure` or `aws,azure`). No account or key is needed, and prices are cached for 24 hours.

| Cloud | Priced live | Region setting |
|-------|-------------|----------------|
| AWS | Fargate on ARM, RDS PostgreSQL with gp3 storage, Application Load Balancer | `PRICING_REGION` |
| Azure | Container Apps, PostgreSQL flexible server B1ms, Container Registry Basic | `AZURE_PRICING_REGION` |
| Google Cloud, Kubernetes | Nothing. A fixed model, labelled `ESTIMATE` | |

NAT, data transfer and public IPv4 are not included, so a real bill is higher. Google Cloud prices could come from the Cloud Billing Catalog, but that needs an API key created in your own project.

## Planned

Applying to real AWS, Azure or Google Cloud accounts from Orbitron itself is not built yet: it needs short-lived, scoped credentials injected into the runner's jobs, behind the same approval. Until then the generated GitHub Actions workflow does it from your own repository, without stored keys; see [Keyless cloud access](keyless-cloud-access.md). The rest of what is not built yet is in the [design notes](design-notes.md#not-in-scope-yet).
