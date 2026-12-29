# Configuration

Every setting is in [`.env.example`](../.env.example) with a comment. These are the ones that matter first:

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | PostgreSQL connection string |
| `JWT_SECRET`, `ENCRYPTION_KEY` | At least 32 random characters each. The API refuses to start in production without them. `ENCRYPTION_KEY` encrypts stored model keys, GitHub tokens, 2FA secrets and the variables of released apps. With another key they cannot be read and have to be saved again |
| `FRONTEND_URL` | Allowed origins for CORS and the socket, comma-separated |
| `RUNNER_URL`, `RUNNER_TOKEN` | The runner. Without it, builds and scans are `NOT RUN` |
| `RELEASE_PUBLIC_HOST`, `RELEASE_BIND` | Where people open released apps, and which host address they are published on |
| `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OLLAMA_BASE_URL` | Model providers. Users can add their own keys in Settings |
| `LIVE_PRICING` | Any of `aws`, `azure` and `gcp`, comma-separated |
| `KUBERNETES_NODE` | The node Kubernetes workloads are priced against, as `price/vCPU/GiB`. Default `Standard_D2s_v5/2/8`. See [What is real](what-is-real.md#prices) |
| `GCP_PRICING_API_KEY` | Google Cloud API key for live Google Cloud prices. See [What is real](what-is-real.md#prices) |
| `PROVISION_MODE`, `RUNNER_PROVISION` | Both `localstack` to run `tofu apply` against LocalStack |
| `OIDC_ISSUER_URL`, `OIDC_PRIVATE_KEY` | The API's public `https` address and signing key, to plan and apply in connected AWS accounts. The runner needs `RUNNER_PROVISION=aws`. See [Applying to your AWS account](aws-accounts.md) |
| `RUNNER_KUBERNETES` | `on` (on the runner) to release the Kubernetes target to a cluster. See [Kubernetes releases](#kubernetes-releases) |
| `METRICS_TOKEN` | Bearer token for `/api/metrics`. Leave empty only on a private network |
| `REDIS_URL` | Shares rate-limit counts between API replicas. Without it each replica counts in memory |
| `TRUST_PROXY` | Which proxies may name the client in `X-Forwarded-For`. The default trusts loopback and private addresses, which fits nginx in the compose file and an ingress controller. Set `false` when the API takes traffic straight from the internet on a private address, or list your proxies' addresses |
| `ALLOW_PRIVATE_URLS` | Keep `false`. It stops webhooks and model addresses from pointing into your own network |
| `GITHUB_READ_TOKEN` | Reads public GitHub repositories with 5,000 requests an hour instead of 60 per address. Never used for a private repository, which needs the user's own connected account |
| `STRIPE_*`, `SMTP_*` | Billing and email, both optional |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_REDIRECT_URI` | GitHub sign-in and account connection, optional. The OAuth app's callback URL must be the same as `GITHUB_REDIRECT_URI`: `<API address>/api/github/callback` |

## The runner

The API has no Docker socket and no Docker CLI. Only the runner mounts `/var/run/docker.sock`, and it accepts a short list of token-protected calls: release, restart, update limits, stop, remove, inspect, logs, scan, provision, cloud (real AWS accounts) and mirror refresh. Callers cannot choose images, mounts or flags. The socket is still root-equivalent on that host, so treat the runner's host accordingly.

Scan and provision jobs run one tool in one container, with the files streamed in on stdin:

- non-root user (uid 10001), read-only root filesystem, memory-backed work directory
- all capabilities dropped, `no-new-privileges`, at most 256 processes
- 1 GB of memory (3 GB for `validate` and provisioning), 2 CPUs, a timeout, and a kill when the caller disconnects. An apply in a real account is the exception: it is never cut off, and at its time limit OpenTofu is asked to stop and write its state
- no network for Checkov, Hadolint and the Trivy image scan. `validate` and provisioning install providers from a read-only mirror that only the runner fills, from its own `MIRROR_PROVIDERS` list
- the Trivy image scan gets the image from `docker save` on stdin, into a work directory of `IMAGE_SCAN_MB` (runner setting, default 2048) plus 1 GB of memory. A larger image is reported `NOT RUN`
- inputs are checked twice: no absolute or `..` paths, at most 50 files, 256 KB each, 4 MB in total

Released apps run as `orbitron-live-<id>` with a memory and CPU limit, 512 processes, `no-new-privileges`, several capabilities dropped and log rotation.

## Kubernetes releases

A deployment with the Kubernetes target can be released to a cluster instead of running as a container. These settings belong to the runner; the API asks the runner what it can do and needs no setting of its own.

| Variable | Default | Purpose |
|----------|---------|---------|
| `RUNNER_KUBERNETES` | off | `on` turns Kubernetes releases on. `RUNNER_RELEASE` must be on too |
| `KUBE_VOLUME` | `orbitron-kube` | Docker volume with the kubeconfig in `config`. Mounted read-only into the kubectl jobs; the runner never reads it |
| `KUBE_NETWORK` | `bridge` | Docker network of the kubectl jobs and the port-forward, so they reach the API server. `kind` for a kind cluster |
| `KUBE_IMAGES` | `kind:kind` | Where the built image goes: `kind:<cluster>` loads it into the nodes of a kind cluster on the same Docker host, `registry:<host[:port]>` pushes it to a registry the cluster pulls from |
| `KUBE_ROLLOUT_TIMEOUT_S` | `180` | How long a rollout may take before the release counts as failed (30 to 900) |

The runner builds the image as for a container release, puts it where the cluster finds it, and applies the generated manifests to the namespace `orbitron-<id>` with kubectl. The app is reached through a `kubectl port-forward` container named `orbitron-live-<id>` on the release's port, so probes, the watcher, logs, restart, rollback and "Open the app" work as they do for containers. When the pods do not become ready, the earlier pods keep serving (`maxUnavailable: 0`) and the release is rolled back to the last image that answered. Deleting the deployment deletes the namespace.

How to give the runner a cluster is in [Self-hosting](self-hosting.md#kubernetes-releases). When `RUNNER_KUBERNETES` is off, the Kubernetes target runs as a container, and its release shows that the manifests were not applied.

## Provisioning with LocalStack

```bash
export RUNNER_PROVISION=localstack PROVISION_MODE=localstack     # both are off by default
docker compose --profile live --profile localstack up -d --build
```

The runner, not the API, fixes the endpoint, the network, the dummy credentials and a provider override, so a plan can only reach the emulator. State lives in one volume per deployment, `plan` reads it (real drift), and only one job per deployment runs at a time. LocalStack Community does not emulate every service; RDS and parts of ECS are paid features there.

## Metrics

The API exposes Prometheus metrics at `/api/metrics`: pipeline runs and the time spent in each stage, estimated costs, whether each release answered its last probe, the watcher's recovery attempts, and the Node.js process. Set `METRICS_TOKEN` and give Prometheus the same value as a bearer token. The production nginx configuration hides the path from the public side either way.
