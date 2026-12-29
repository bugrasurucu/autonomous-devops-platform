# Orbitron

[![CI](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/ci.yml)
[![CD](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/cd.yml/badge.svg)](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/cd.yml)
[![CodeQL](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/codeql.yml/badge.svg)](https://github.com/bugrasurucu/autonomous-devops-platform/actions/workflows/codeql.yml)

Infrastructure agents that show their work.

Point Orbitron at a Git repository. It reads the code, writes a Dockerfile, OpenTofu for AWS, Google Cloud or Azure (or Kubernetes manifests) and a GitHub Actions workflow, scans and prices them with real tools, waits for a person before production, then builds and runs the app and keeps it answering.

Every result says whether it ran. `REAL` is a tool's own output. `NOT RUN` means the tool was not available and nothing was filled in. `HELD` waits for a person. Prices are `LIVE` from a public price list or an `ESTIMATE`.

## What it does

| Stage | What runs |
|-------|-----------|
| Analyze | Reads the repository through the GitHub, GitLab or Bitbucket API. No stack is invented when it cannot |
| Generate | Writes and stores the bundle: Dockerfile, OpenTofu or Kubernetes manifests, a GitHub Actions workflow |
| Validate and scan | `tofu validate`, Checkov and Hadolint in throw-away containers with no network; Trivy on the built image at release |
| Cost and budget | Prices the architecture, live from the AWS and Azure price lists, and from Google's catalog with an API key, when enabled |
| Approval | Production waits for a person, and so does every change to a real AWS account |
| Provision | Applies the approved plan in your AWS account, or runs `tofu apply` against LocalStack, when enabled |
| Build, run and probe | Builds the image at the analyzed commit, runs it with limits (or applies the Kubernetes manifests to a cluster) and probes it, then keeps it answering |

Each stage, the agents behind them and what the bundle contains: [The pipeline](docs/pipeline.md).

## Quick start

You need Docker. Node.js 24 (24.9 or later) is needed only for development outside containers.

```bash
cp .env.example .env
# set JWT_SECRET and ENCRYPTION_KEY: openssl rand -hex 32
docker compose up --build -d
```

Open http://localhost:3000, create an account and choose **New deployment**. Without the runner the pipeline analyzes, generates and prices, and marks the scans and the release `NOT RUN`.

To build, scan and run for real, start the runner too:

```bash
export RUNNER_TOKEN=$(openssl rand -hex 24) RUNNER_URL=http://runner:4600
docker compose --profile live up -d --build
```

| Service | Address |
|---------|---------|
| Web console | http://localhost:3000 |
| API | http://localhost:3001/api |
| Prometheus | http://localhost:9090 |
| Grafana | http://localhost:3002 |

Released apps appear at `http://RELEASE_PUBLIC_HOST:<port>`. A step-by-step walk-through is in [Getting started](docs/getting-started.md).

### Development

```bash
npm install && npm install --prefix backend && npm install --prefix frontend
docker compose up -d postgres redis
cp .env.example backend/.env
npm run db:migrate
npm run dev            # API on :3001 with reload, web console on :3000
```

## Documentation

The documentation lives in [`docs/`](docs/README.md), and the web console serves the same pages at `/docs`.

| Page | What it covers |
|------|----------------|
| [Getting started](docs/getting-started.md) | Run Orbitron locally and take one repository to a running app |
| [What is real](docs/what-is-real.md) | Every capability and its status, and where prices come from |
| [The pipeline](docs/pipeline.md) | The stages, approval, recovery after a release, the agents and the generated bundle |
| [Incidents and notifications](docs/incidents.md) | The release watcher, Alertmanager, Prometheus rules, Slack, webhooks, email and PagerDuty |
| [Configuration](docs/configuration.md) | Settings, the runner's limits, LocalStack, metrics |
| [Self-hosting](docs/self-hosting.md) | Docker Compose, Helm, signed images, plans and billing |
| [Security model](docs/security.md) | Secrets, tenancy, outbound and inbound checks, supply chain |
| [Architecture](docs/architecture.md) | Components, a deployment step by step, trust boundaries, data model |
| [Keyless cloud access](docs/keyless-cloud-access.md) | Trusting the generated workflow in AWS, Google Cloud and Azure without stored keys |
| [API](docs/api.md) | Routes and live updates |
| [Design notes](docs/design-notes.md) | Why it is built this way, what was removed, what is deferred |

## Tests and CI

```bash
npm run lint
npm test               # backend unit tests, docs renderer tests and runner tests
npm run test:e2e       # browser tests; see CONTRIBUTING.md for the database they need
npm run test:e2e:release   # one full release from the browser, with a runner on real Docker
```

[CONTRIBUTING.md](CONTRIBUTING.md) explains the integration tests against PostgreSQL, the runner's end-to-end test against real Docker and the browser tests with Playwright.

| Workflow | What it does |
|----------|--------------|
| `ci.yml` | Backend: migrations and a schema-drift check, type check, lint and format, unit tests, runner tests, integration tests, build. Frontend: type check, lint, build. Helm: lint, render and validate against the Kubernetes schemas. Runner: builds the runner and job images and runs `runner/e2e.js` against real Docker. Browser: Playwright against the real API, with an accessibility scan. Release: deploys `examples/node-service` from the console twice, once as a container and once to a kind cluster from its generated manifests, scans it, builds it, releases it and checks that it answers |
| `real-repositories.yml` | On changes to the pipeline or the runner: analyzes, builds, starts and probes pinned open source repositories (NestJS, Next.js, Bun, Django, Flask, FastAPI, Go, Spring Boot, Quarkus and static sites) the way a release does |
| `cd.yml` | Publishes the five images with SBOM, provenance and a keyless signature |
| `codeql.yml` | Code scanning for TypeScript and the workflows |

## Roadmap

1. **A first run against AWS itself.** [Applying to an AWS account](docs/aws-accounts.md) is built and tested against a local AWS API; Google Cloud and Azure come after it.
2. **Google Cloud prices checked against the live catalog.** They are read from the Cloud Billing Catalog when `GCP_PRICING_API_KEY` is set, but the SKU matching has only been tested against sample responses, because the catalog answers only with a key from your own project.

The reasoning behind the current design, and what was removed, is in the [design notes](docs/design-notes.md).

## License

[MIT](LICENSE)
