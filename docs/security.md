# Security model

| Area | Control |
|------|---------|
| Secrets | Required and at least 32 characters in production. Stored keys and tokens are encrypted with AES-256-GCM, with full 16-byte authentication tags required on decryption, and never returned |
| Variables of released apps | Encrypted like the keys above, and the API returns their names only. Builds get them as secrets rather than build arguments. Someone with access to the runner's Docker host or cluster can read them, and so can the app itself |
| Tenancy | Every query is scoped to the signed-in user; the integration tests check this against a real database |
| Outbound calls | Webhook, Slack and Ollama addresses must be public `https` (Ollama may use `http`), checked against private, loopback, link-local and metadata ranges after DNS resolution |
| Inbound webhooks | Alertmanager addresses carry an HMAC token per account; Stripe webhooks are verified against the raw body |
| Audit log | Records who did what and whether it worked. Request bodies are redacted: anything that looks like a password, token, key or code is replaced |
| Account deletion | Stops and removes the user's released containers and images, then deletes the data |
| AWS accounts | No cloud key is stored. The API signs a five-minute token for one organization and one environment, and AWS returns a role session: read-only for a plan, up to an hour for an approved apply. A role that would also accept another organization is refused. See [Applying to your AWS account](aws-accounts.md) |
| Sign-in limits | 20 attempts a minute per client address on sign-in, registration, 2FA and password changes, read through the deployment's proxy (`TRUST_PROXY`), so one client cannot use up everyone's attempts |
| Transport | API: Helmet headers with a `default-src 'none'` content policy. Console: a content policy that allows scripts, styles, fonts and connections only from its own origin (and the API's, when separate), no plugins, no framing and no forms posting elsewhere. CORS and socket origin allow-lists |
| Supply chain | CodeQL, Dependabot, SBOM and provenance on every published image, keyless Sigstore signatures |

## Jobs and the runner

The API cannot reach Docker. The runner holds the socket and accepts only a short list of calls; every scan and every apply is a throw-away container with no network (or only a read-only provider mirror), a read-only root, all capabilities dropped and a non-root user. The details are in [Configuration](configuration.md#the-runner).

The Docker socket is still root-equivalent on the runner's host. Run the runner on a host that holds nothing else of value, and keep its token as secret as a root password.

Kubernetes releases add a kubeconfig, which the runner mounts read-only into its kubectl jobs and never reads. Before anything is applied, the runner checks the manifests against an allow-list: only a ServiceAccount, one Deployment with one container (the image it built), a ClusterIP Service, a PodDisruptionBudget, a HorizontalPodAutoscaler for that Deployment and NetworkPolicies; no host paths, host networking, privileged containers, added capabilities other than `NET_BIND_SERVICE`, or probes that run commands. Each release gets its own namespace with the `restricted` Pod Security Standard enforced, a ResourceQuota (10 pods, 8 CPUs, 8 GiB, no volume claims, load balancers or node ports) and default limits. Give the runner a cluster made for this, as with its Docker host.

When real AWS accounts are on, the API's signing key and the runner deserve the most care: the key can enter every connected account, and the runner sees each session while a job runs. A saved plan holds values from the state, so it stays in a volume on the runner only until it is applied, rejected or replaced.

## Reporting a vulnerability

Report it privately through the repository's private vulnerability reporting, not in a public issue. The supported versions and what to include are in [SECURITY.md](../SECURITY.md).
