# Example service

A small Node.js HTTP service with no dependencies, for trying a full release. It answers `GET /` with its name, its start time and the value of `GREETING`, and `GET /healthz` with `{"ok":true}`.

It has no Dockerfile on purpose: Orbitron writes one, scans it and builds the image. To release it, start a deployment from the console with:

| Field | Value |
|-------|-------|
| Repository | `bugrasurucu/autonomous-devops-platform` |
| Directory | `examples/node-service` |
| Environment | `staging` (production waits for an approval first) |

With a runner configured, the run ends with the service built, running and answering on the address the release shows. To see a variable arrive, give `GREETING` a value under **Variables** on the deployment's page and restart the release there. The browser test in [`e2e/release`](../../e2e/release) does all of this in CI.

Run it on its own with `npm start`; it listens on `PORT`, 3000 when unset.
