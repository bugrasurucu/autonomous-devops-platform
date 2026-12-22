# Orbitron documentation

Orbitron takes a Git repository to a running app and shows its work at every step. It reads the code, writes a Dockerfile, OpenTofu for AWS, Google Cloud or Azure (or Kubernetes manifests) and a GitHub Actions workflow, scans and prices them with real tools, waits for a person before production, then builds and runs the app and keeps it answering.

## How to read a result

Each stage of a run carries one label. Nothing is filled in to look complete.

| Label | Meaning |
|-------|---------|
| `REAL` | A tool's own output: OpenTofu, Checkov, Hadolint, Trivy, an HTTP probe |
| `FAILED` | The tool ran and the check did not pass. The run stops there |
| `HELD` | Waiting for a person, such as the approval before production |
| `NOT RUN` | The tool was not available, so nothing was recorded. The reason is shown next to it |
| `LIVE` | A price read from the cloud's public price list |
| `ESTIMATE` | A price from a fixed model, for comparison and never a quote |

## Where to go next

| If you want to | Read |
|----------------|------|
| Run Orbitron on your machine and deploy one repository | [Getting started](getting-started.md) |
| Know what is built, what is modelled and what is planned | [What is real](what-is-real.md) |
| Understand each stage, the agents and the generated files | [The pipeline](pipeline.md) |
| Bring in alerts and send notifications | [Incidents and notifications](incidents.md) |
| Let it create infrastructure in your AWS account | [Applying to your AWS account](aws-accounts.md) |
| Run it for a team | [Configuration](configuration.md) and [Self-hosting](self-hosting.md) |
| Check the boundaries before you trust it | [Security model](security.md) and [Architecture](architecture.md) |
