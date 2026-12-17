# Getting started

This gets Orbitron running on your machine and takes one repository through the pipeline. The [README](../README.md) has the full reference.

## Requirements

- Node.js 20 or newer and npm
- Docker (for PostgreSQL, Redis, and the optional runner)
- Git

## 1. Configure

```bash
git clone https://github.com/bugrasurucu/autonomous-devops-platform.git
cd autonomous-devops-platform
cp .env.example .env
```

Set `JWT_SECRET` and `ENCRYPTION_KEY` in `.env`. Each must be at least 32 random characters:

```bash
openssl rand -hex 32
```

## 2. Start

The simplest way is everything in containers:

```bash
docker compose up --build -d
```

The dashboard is on http://localhost:3000 and the API on http://localhost:3001/api. Check that the API is up:

```bash
curl http://localhost:3001/api/health
```

To work on the code with hot reload instead, start only the databases and run the apps yourself:

```bash
docker compose up postgres redis -d

cd backend
npm install
npx prisma generate
npx prisma migrate deploy      # never `db push`: the migration history is the source of truth
npm run start:dev              # http://localhost:3001

cd ../frontend
npm install
npm run dev                    # http://localhost:3000
```

## 3. Run your first deployment

1. Open http://localhost:3000 and create an account.
2. Go to **Repositories**, connect GitHub, and pick a repository. Or use **Dashboard** and enter a public repository.
3. Choose a target cloud, a region and a monthly budget, then choose **Deploy**.
4. Open **Pipeline** and expand each stage. Every tool result says `REAL` or `NOT RUN`.
5. Open **Deployments** to read the generated Dockerfile, OpenTofu, Kubernetes manifest and GitHub Actions workflow, the plan diff, the security gate and the cost report.
6. To hand the files to your own repository, use **Prepare GitHub Setup PR**.

At this point scanners show `NOT RUN` unless the real tools are available. Turn them on in the next step.

## 4. Turn on the real tools (optional)

Scans, plans and previews run as throw-away containers on the runner:

```bash
export RUNNER_TOKEN=$(openssl rand -hex 24)
export RUNNER_URL=http://runner:4600
docker compose --profile live up -d --build
```

For real `tofu plan` and `apply` against a free local AWS emulator, add the LocalStack profile and set both opt-ins:

```bash
export RUNNER_PROVISION=localstack PROVISION_MODE=localstack
docker compose --profile live --profile localstack up -d --build
```

`apply` and `destroy` always wait for your approval. See [Real tool execution](../README.md#real-tool-execution) and [Provisioning with LocalStack](../README.md#provisioning-with-localstack).

## 5. Live prices (optional)

Add this to `.env` to price AWS and Azure lines from their public price lists. No account or key is needed:

```bash
LIVE_PRICING=aws,azure
```

Lines that are not live are labelled `estimate`. See [Pricing](../README.md#pricing).

## Troubleshooting

- **The API exits at start-up in production.** `JWT_SECRET` or `ENCRYPTION_KEY` is missing or shorter than 32 characters.
- **A scan says `NOT RUN`.** The runner is not configured or the scanner image is not built. Run `docker compose --profile live build scanner`.
- **`tofu init` fails with `no available releases match`.** The config pins a provider version the mirror does not have. Refresh the mirror, or set `RUNNER_MIRROR=off`.
- **The dashboard log panel says "not connected".** The log stream is down. It never shows invented entries and retries every 10 seconds.
