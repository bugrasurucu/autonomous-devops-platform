# API

Routes are under `/api` and need `Authorization: Bearer <token>` unless marked public. The token comes from `POST /api/auth/login`.

| Area | Routes |
|------|--------|
| Auth | `POST /auth/register`, `POST /auth/login` (public), `GET /auth/me`, `PUT /auth/profile`, `POST /auth/change-password`, `/auth/2fa/*`, `GET /auth/export`, `DELETE /auth/account`, `GET /auth/github` |
| Deployments | `GET /deployments/targets`, `POST /deployments`, `GET /deployments`, `GET /deployments/:id`, `…/status`, `…/logs`, `…/compare`, `…/approve`, `…/reject`, `…/rerun`, `…/rollback`, `…/restart`, `…/stop`, `…/pull-request`, `…/destroy`, `DELETE /deployments/:id`, `GET` and `PUT /deployments/:id/variables`, `DELETE /deployments/:id/variables/:name` (names only, a value is never returned) |
| Incidents | `GET /incidents`, `GET /incidents/stats`, `POST /incidents`, `POST /incidents/check`, `GET /incidents/webhook`, `POST /incidents/:id/resolve`, `POST /incidents/:id/remediate`, `POST /incidents/hooks/alertmanager/:token` (public, token in the path) |
| Agents | `GET /agents`, `GET /agents/tools`, `GET /agents/models`, `GET /agents/executions`, `POST /agents/:id/run` |
| Costs | `GET /finops`, `GET /finops/compare`, `GET /token-usage` |
| Settings | `/settings/api-keys`, `/settings/agent-models`, `GET /settings/usage`, `/notifications/channels` |
| GitHub | `GET /github/oauth-url`, `GET /github/status`, `GET /github/repos`, `DELETE /github/disconnect` |
| Account | `GET /tenants/me`, `GET /tenants/audit-logs`, `GET /tenants/audit-logs/export`, `GET /billing/plans`, `POST /billing/checkout`, `POST /billing/portal`, `POST /billing/webhook` (Stripe) |
| Operations | `GET /health`, `GET /health/ready`, `GET /metrics` (public, or `METRICS_TOKEN`) |

Live updates arrive over Socket.IO at `/socket.io/`, authenticated with the same token.

Sign-in, registration and the 2FA and password endpoints allow 20 attempts a minute per client address. In production other requests are counted per signed-in user (per address when signed out): 1,200 reads a minute, and changes by plan, from 5,000 a minute on Free. A request over the limit gets `429`. Behind a proxy the address comes from `X-Forwarded-For`; see `TRUST_PROXY` in [Configuration](configuration.md).
