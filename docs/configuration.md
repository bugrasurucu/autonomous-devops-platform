# Configuration

Every setting is in [`.env.example`](../.env.example) with a comment. These are the ones that matter first:

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | PostgreSQL connection string |
| `JWT_SECRET`, `ENCRYPTION_KEY` | At least 32 random characters each. The API refuses to start in production without them. `ENCRYPTION_KEY` encrypts stored model keys, GitHub tokens and 2FA secrets |
| `FRONTEND_URL` | Allowed origins for CORS and the socket, comma-separated |
| `RUNNER_URL`, `RUNNER_TOKEN` | The runner. Without it, builds and scans are `NOT RUN` |
| `RELEASE_PUBLIC_HOST`, `RELEASE_BIND` | Where people open released apps, and which host address they are published on |
| `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OLLAMA_BASE_URL` | Model providers. Users can add their own keys in Settings |
| `LIVE_PRICING` | `aws`, `azure` or `aws,azure` |
| `PROVISION_MODE`, `RUNNER_PROVISION` | Both `localstack` to run `tofu apply` against LocalStack |
| `METRICS_TOKEN` | Bearer token for `/api/metrics`. Leave empty only on a private network |
| `ALLOW_PRIVATE_URLS` | Keep `false`. It stops webhooks and model addresses from pointing into your own network |
| `GITHUB_READ_TOKEN` | Reads public GitHub repositories with 5,000 requests an hour instead of 60 per address. Never used for a private repository, which needs the user's own connected account |
| `STRIPE_*`, `SMTP_*`, `GITHUB_CLIENT_*` | Billing, email and GitHub sign-in, all optional |

## The runner

The API has no Docker socket and no Docker CLI. Only the runner mounts `/var/run/docker.sock`, and it accepts a short list of token-protected calls: release, restart, update limits, stop, remove, inspect, logs, scan, provision and mirror refresh. Callers cannot choose images, mounts or flags. The socket is still root-equivalent on that host, so treat the runner's host accordingly.

Scan and provision jobs run one tool in one container, with the files streamed in on stdin:

- non-root user (uid 10001), read-only root filesystem, memory-backed work directory
- all capabilities dropped, `no-new-privileges`, at most 256 processes
- 1 GB of memory (3 GB for `validate` and provisioning), 2 CPUs, a timeout, and a kill when the caller disconnects
- no network for Checkov and Hadolint. `validate` and provisioning install providers from a read-only mirror that only the runner fills, from its own `MIRROR_PROVIDERS` list
- inputs are checked twice: no absolute or `..` paths, at most 50 files, 256 KB each, 4 MB in total

Released apps run as `orbitron-live-<id>` with a memory and CPU limit, 512 processes, `no-new-privileges`, several capabilities dropped and log rotation.

## Provisioning with LocalStack

```bash
export RUNNER_PROVISION=localstack PROVISION_MODE=localstack     # both are off by default
docker compose --profile live --profile localstack up -d --build
```

The runner, not the API, fixes the endpoint, the network, the dummy credentials and a provider override, so a plan can only reach the emulator. State lives in one volume per deployment, `plan` reads it (real drift), and only one job per deployment runs at a time. LocalStack Community does not emulate every service; RDS and parts of ECS are paid features there.

## Metrics

The API exposes Prometheus metrics at `/api/metrics`: pipeline runs and the time spent in each stage, estimated costs, whether each release answered its last probe, the watcher's recovery attempts, and the Node.js process. Set `METRICS_TOKEN` and give Prometheus the same value as a bearer token. The production nginx configuration hides the path from the public side either way.
