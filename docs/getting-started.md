# Getting started

This gets Orbitron running on your machine and takes one repository from analysis to a running app. [Configuration](configuration.md) lists every setting, and [What is real](what-is-real.md) what each part does today.

## Requirements

- Docker with Compose
- Node.js 24.9 or later and npm, only to work on the code outside containers
- Git

## 1. Configure

```bash
git clone https://github.com/bugrasurucu/autonomous-devops-platform.git
cd autonomous-devops-platform
cp .env.example .env
```

Set `JWT_SECRET` and `ENCRYPTION_KEY` in `.env`, each at least 32 random characters:

```bash
openssl rand -hex 32
```

Add a model key if you want agent reviews (`GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `OLLAMA_BASE_URL`). Without one the pipeline still runs every check and writes its summaries from the results.

## 2. Start

To build, scan and run apps you need the runner, the one service with access to Docker:

```bash
export RUNNER_TOKEN=$(openssl rand -hex 24) RUNNER_URL=http://runner:4600
docker compose --profile live up -d --build
curl http://localhost:3001/api/health
```

Without the `live` profile everything except scans and releases still works, and those stages say `NOT RUN`.

## 3. Your first deployment

1. Open http://localhost:3000 and create an account.
2. Choose **New deployment**. Enter a public repository (for example `https://github.com/heroku/node-js-getting-started`), or connect GitHub in Settings to pick a private one. For one service of a monorepo, also give its folder as the **Directory**. This repository has a small service to try: repository `bugrasurucu/autonomous-devops-platform`, directory `examples/node-service`.
3. Pick the target cloud, the environment and a monthly budget, then **Start the pipeline**.
4. The run page fills in as each stage finishes: what the analysis found, the generated files, the scan results with each tool's own output, the cost lines with `LIVE` or `ESTIMATE`.
5. A production deployment stops at **Approval**. Read the findings and the cost, then **Approve** or **Reject**.
6. The last stage builds the image and runs it. The address appears on the run page, for example `http://localhost:4514`.

If the app needs settings, such as a database address, add them under **Variables** on the same page, one by one or by pasting a `.env` file. Names found in the repository's `.env.example` are offered there. The app gets them with its next start, so press **Restart with it** when it is already running. An app that needs one while it is built, as Next.js and Vite apps can, needs **Run again**.

From the deployment you can **Restart**, **Roll back** to an earlier image, **Run again** from the latest commit, or **Open pull request** to put the generated files into your own repository.

## 4. Watch it heal

The watcher probes released apps every 30 seconds. Stop one to see it work:

```bash
docker kill orbitron-live-<deployment id>
```

Within a minute an incident opens on **Incidents**, the container is restarted, and the incident closes once the app answers. Each attempt is listed on the incident.

To bring your own alerts in, copy the webhook address from the Incidents page into Alertmanager's `webhook_configs` with `send_resolved: true`.

## 5. Optional extras

| Want | Do |
|------|----|
| Live AWS and Azure prices | `LIVE_PRICING=aws,azure` in `.env` |
| Live Google Cloud prices | `gcp` in `LIVE_PRICING` and an API key in `GCP_PRICING_API_KEY`, as in [What is real](what-is-real.md#prices) |
| Real `tofu plan` and `apply` without a cloud account | `RUNNER_PROVISION=localstack PROVISION_MODE=localstack`, then `docker compose --profile live --profile localstack up -d --build` |
| Releases to a local Kubernetes cluster | A kind cluster and `RUNNER_KUBERNETES=on`, as in [Self-hosting](self-hosting.md#kubernetes-releases) |
| Slack, email, PagerDuty or webhook alerts | Settings, Notifications |
| Metrics and dashboards | Prometheus on http://localhost:9090 and Grafana on http://localhost:3002 are part of the default stack |

## Working on the code

```bash
npm install && npm install --prefix backend && npm install --prefix frontend
docker compose up -d postgres redis
cp .env.example backend/.env
npm run db:migrate         # applies the migration history; never use `prisma db push`
npm run dev                # API on :3001 and the web console on :3000, both reloading
```

`npm run lint` and `npm test` check everything; [CONTRIBUTING.md](../CONTRIBUTING.md) has the integration tests.

## Troubleshooting

| Symptom | Cause |
|---------|-------|
| The API exits at start-up in production | `JWT_SECRET` or `ENCRYPTION_KEY` is missing or shorter than 32 characters |
| Scans and the release say `NOT RUN` | The runner is not configured, or the job image is missing: `docker compose --profile live build scanner` |
| `tofu init` fails with `no available releases match` | The configuration pins a provider version the mirror does not have. Refresh the mirror, or set `RUNNER_MIRROR=off` |
| The console shows "Offline" | The socket cannot reach the API. Check `FRONTEND_URL` lists the address you opened |
| An agent review says the model timed out | The provider was slow, and so was its quickest model. The stage keeps its tool results; reviews give up after 45 seconds |
| A review says another model reviewed instead | The chosen model timed out, was overloaded or ran out of quota, so the provider's quickest model answered. The note gives the reason |
| Analysis says the host's rate limit is used up | GitHub allows 60 requests an hour without a token. Set `GITHUB_READ_TOKEN`, or connect GitHub in Settings |
| A monorepo says it has no root Dockerfile | Give the service's folder as the **Directory**, or add a Dockerfile |
| A release fails and the log names a missing variable such as `DATABASE_URL` | Add it under **Variables** on the deployment's page, then restart the release, or **Run again** when the build failed |
| A released app answers locally but not from another machine | Set `RELEASE_PUBLIC_HOST` to the host name, and keep `RELEASE_BIND=0.0.0.0` |
