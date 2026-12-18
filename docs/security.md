# Security model

| Area | Control |
|------|---------|
| Secrets | Required and at least 32 characters in production. Stored keys and tokens are encrypted with AES-256-GCM and never returned |
| Tenancy | Every query is scoped to the signed-in user; the integration tests check this against a real database |
| Outbound calls | Webhook, Slack and Ollama addresses must be public `https` (Ollama may use `http`), checked against private, loopback, link-local and metadata ranges after DNS resolution |
| Inbound webhooks | Alertmanager addresses carry an HMAC token per account; Stripe webhooks are verified against the raw body |
| Audit log | Records who did what and whether it worked. Request bodies are redacted: anything that looks like a password, token, key or code is replaced |
| Account deletion | Stops and removes the user's released containers and images, then deletes the data |
| Transport | Helmet headers with a strict content policy, CORS and socket origin allow-lists |
| Supply chain | CodeQL, Dependabot, SBOM and provenance on every published image, keyless Sigstore signatures |

## Jobs and the runner

The API cannot reach Docker. The runner holds the socket and accepts only a short list of calls; every scan and every apply is a throw-away container with no network (or only a read-only provider mirror), a read-only root, all capabilities dropped and a non-root user. The details are in [Configuration](configuration.md#the-runner).

The Docker socket is still root-equivalent on the runner's host. Run the runner on a host that holds nothing else of value, and keep its token as secret as a root password.

## Reporting a vulnerability

Report it privately through the repository's private vulnerability reporting, not in a public issue. The supported versions and what to include are in [SECURITY.md](../SECURITY.md).
