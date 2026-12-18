# Self-hosting

Orbitron runs on one Docker host or on Kubernetes. Either way, releases and scans need the runner on a host with Docker.

## One host with Docker Compose

`docker-compose.prod.yml` puts nginx in front of the web console and the API, keeps PostgreSQL and Redis off the host network, refuses to start without the required secrets, and hides `/api/metrics` from the public side.

```bash
cp .env.example .env    # set JWT_SECRET, ENCRYPTION_KEY, POSTGRES_PASSWORD and RUNNER_TOKEN
docker compose -f docker-compose.prod.yml up -d --build
```

Put TLS in front of nginx, with a load balancer or certbot. Released apps listen on ports 4500 to 4899; set `RELEASE_PUBLIC_HOST` to the name people use to reach them.

## Kubernetes with Helm

The chart in [`charts/orbitron`](../charts/orbitron) installs the API and the web console, with an optional ingress and network policies. The API runs as one replica, because the pipeline and the watcher run in that process. Bring PostgreSQL and a Secret:

```bash
kubectl create secret generic orbitron \
  --from-literal=DATABASE_URL=postgresql://... \
  --from-literal=JWT_SECRET=$(openssl rand -hex 32) \
  --from-literal=ENCRYPTION_KEY=$(openssl rand -hex 32)
helm install orbitron charts/orbitron --set ingress.enabled=true --set ingress.host=orbitron.example.com
```

Releases and scans still need a runner on a Docker host; set `api.env.RUNNER_URL` to reach it. With the ingress on, add `METRICS_TOKEN` to the Secret.

## Images and signatures

Every push to `main` and every `v*` tag publishes `api`, `web`, `runner` and `scanner` to `ghcr.io/bugrasurucu/autonomous-devops-platform/`, each with an SBOM, build provenance and a keyless Sigstore signature. Verify one before you run it:

```bash
cosign verify ghcr.io/bugrasurucu/autonomous-devops-platform/api:main \
  --certificate-identity-regexp 'https://github.com/bugrasurucu/autonomous-devops-platform/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

## Plans and billing

The API enforces each plan's limits.

| Plan | Price | Deployments a month | Agent tokens a month |
|------|-------|---------------------|----------------------|
| Free | $0 | 10 | 250,000 |
| Starter | $9 | 50 | 1,000,000 |
| Pro | $29 | Unlimited | 3,000,000 |
| Enterprise | Custom | Unlimited | 20,000,000 |

With `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and a `STRIPE_PRICE_*` for each paid plan, upgrades go through Stripe Checkout and the customer portal, and plan changes arrive by the signed webhook. Without Stripe, people can change their own plan only outside production, or where `ALLOW_SELF_SERVICE_PLAN_CHANGE=true`.
