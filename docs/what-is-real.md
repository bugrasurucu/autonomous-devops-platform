# What is real

A DevOps tool that quietly simulates things is worse than none. This is every capability and its status today. The landing page shows the same table in short.

| Capability | Status | Notes |
|------------|--------|-------|
| Accounts, JWT, TOTP 2FA, rate limits, audit log | Real | bcrypt, 2FA with recovery codes, signed OAuth `state`. Audit entries never contain passwords, tokens or keys |
| Repository analysis | Real | GitHub, GitLab and Bitbucket, private repositories through your GitHub connection. One folder of a monorepo can be deployed on its own |
| `tofu validate`, Checkov, Hadolint | Real with the runner | Jobs with no network (validate uses a read-only provider mirror), dropped capabilities, read-only root |
| Trivy scan of the built image | Real with the runner | Same locked-down job with no network. The vulnerability database is the one baked into the scanner image, and its date is shown with the result. `NOT RUN` when Trivy is missing, the image is larger than `IMAGE_SCAN_MB`, or the scan fails to report. Never blocks a release |
| Build, run, probe, restart, rollback | Real with the runner | Needs a Docker host. Apps get ports 4500 to 4899. CI deploys `examples/node-service` from the console on every change |
| Releases to Kubernetes | Real with the runner and a cluster | The Kubernetes target's generated manifests, applied to a cluster you give the runner. Without one, it runs as a container and the release says so. CI releases to a kind cluster on every change |
| Variables of a released app | Real with the runner | Set on the deployment's page or pasted from a `.env` file, stored encrypted and never shown again. A generated Dockerfile's build and the app get them. Orbitron starts no database for a release on the runner: give the app the address of one. In a cloud account the app does not get them; add its variables to the generated infrastructure. On AWS the service already receives the credentials of the database made for it |
| Release watcher and incidents | Real | Plus an Alertmanager webhook and optional Prometheus rules |
| `tofu plan` and `apply` | Real against LocalStack | Opt in on the API and on the runner. `apply` and `destroy` need approval on both |
| Plan and apply in your AWS account | Built, not yet run against AWS itself | Tested end to end against a local AWS API and a token service that checks signatures and trust. Off by default. See [Applying to your AWS account](aws-accounts.md) |
| AWS and Azure prices | Real when `LIVE_PRICING` is set | Public price lists, no account. Cached for 24 hours |
| Google Cloud prices | Estimate, or live with an API key | With `GCP_PRICING_API_KEY`, read from the Cloud Billing Catalog. The matching is tested on sample responses only, not yet on Google's API |
| Kubernetes prices | Real when `LIVE_PRICING` includes `azure`, or at your own node price | The workload's share of one node, from the requests in its manifests. The control plane, ingress and databases are not included |
| Agent reviews and tool runs | Real with a model key | Gemini, Claude, OpenAI or a local Ollama model. Token use comes from the provider's response, Gemini's thinking included. Checked against the Gemini API |
| Notifications | Real | Slack, webhook, email and PagerDuty (with matching resolve) |
| Plans and billing | Real with Stripe | Without Stripe, plan changes are local and allowed outside production |
| Apply in Google Cloud and Azure accounts | Planned | The generated workflow does this from your own repository; Orbitron itself does not yet |

## Prices

Lines come from each cloud's price list when `LIVE_PRICING` names it (any of `aws`, `azure` and `gcp`). AWS and Azure need no account or key. Prices are cached for 24 hours.

| Cloud | Priced live | Region setting |
|-------|-------------|----------------|
| AWS | Fargate, RDS PostgreSQL with gp3 storage, Application Load Balancer | `PRICING_REGION` |
| Azure | Container Apps, PostgreSQL flexible server B1ms, Container Registry Basic | `AZURE_PRICING_REGION` |
| Google Cloud | Cloud Run instance-based CPU and memory; Cloud SQL Enterprise vCPU, memory, db-f1-micro and SSD storage. Only with `GCP_PRICING_API_KEY` | `GCP_PRICING_REGION` |
| Kubernetes | The hourly price of the Azure VM size in `KUBERNETES_NODE` (default `Standard_D2s_v5`) | `AZURE_PRICING_REGION` |

The NAT gateway, public IPv4 addresses, the KMS key and Azure's production database size are priced from a list price in the code and marked as estimates. Data transfer, logs and image storage are not included, so a real bill is higher.

A Kubernetes workload is charged the larger of its CPU share and its memory share of one node. `KUBERNETES_NODE` names that node as `price/vCPU/GiB`: `0.0832/2/8` for a node you pay $0.0832 an hour for on any cluster, or an Azure VM size such as `Standard_D4s_v5/4/16`, whose price is read live.

Google's Cloud Billing Catalog is public, but it answers only requests with an API key. Create one in any project of yours: enable the Cloud Billing API, create an API key under APIs and Services, Credentials, and restrict it to that API. It needs no IAM role and no access to a billing account. Set it as `GCP_PRICING_API_KEY` and add `gcp` to `LIVE_PRICING`.

A Google Cloud price is used only when exactly one on-demand price matches it, in the expected unit, within a factor of four of the list price. Anything else keeps the line an estimate, and the API logs which price was not used and why. This matching has been tested against sample catalog responses, not yet against Google's API itself.

## Planned

Applying to Google Cloud and Azure accounts from Orbitron itself is not built yet. It will follow the [AWS one](aws-accounts.md): short-lived, scoped credentials for the runner's job, behind an approval. Until then the generated GitHub Actions workflow does it from your own repository, without stored keys; see [Keyless cloud access](keyless-cloud-access.md). The rest of what is not built yet is in the [design notes](design-notes.md#not-in-scope-yet).
