# Incidents and notifications

## Where incidents come from

- **The release watcher**, for apps Orbitron runs. Two failed probes in a row open an incident, and the recovery steps are listed on it as they happen; see [the pipeline](pipeline.md#after-the-release).
- **Alertmanager.** The Incidents page shows a private webhook address for your account. A firing alert opens an incident named after its `alertname`; the matching resolved alert closes it. Put `deploy_id` in the alert labels to link it to a deployment.
- **Prometheus rules on the API itself**, with `SIGNALS_ENABLED=true`: target down, CPU, memory and event-loop lag, each after `SIGNAL_CONSECUTIVE` checks in breach. Missing data never opens an incident.

## Connecting Alertmanager

Copy the address from the Incidents page into a receiver, and keep `send_resolved` on so incidents close by themselves:

```yaml
receivers:
  - name: orbitron
    webhook_configs:
      - url: https://orbitron.example.com/api/incidents/hooks/alertmanager/<your token>
        send_resolved: true
```

The token in the address is signed for your account. An address with a wrong or altered token gets `404`, and nothing is recorded.

## Notification channels

Channels are set up in Settings and receive the events you pick: `incident.created`, `incident.resolved`, `deploy.failed`, `deploy.success`, `deploy.approval`.

| Channel | Notes |
|---------|-------|
| Slack | An incoming webhook, which must start with `https://hooks.slack.com/` |
| Webhook | A public `https` address. JSON with the event, title, text, severity and ids |
| Email | Through SMTP. Without `SMTP_HOST` the message is only logged |
| PagerDuty | Events API v2. A resolved incident resolves the alert it opened |

Addresses are checked when saved and again before each send: private, loopback and link-local addresses are refused, and redirects are not followed. After saving, a webhook is shown by its host only and a PagerDuty key by its last four characters, so a secret in the address never reaches the browser again.
