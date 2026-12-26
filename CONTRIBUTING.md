# Contributing

Thanks for helping. This page covers how the repository is laid out, how to run it and what a pull request needs.

## Layout

| Path | What it is |
|------|------------|
| `backend/` | NestJS API: pipeline, agents, incidents, billing. Prisma schema and migrations in `backend/prisma`; `npm install` generates the client into `backend/src/generated`, which is not committed |
| `frontend/` | Next.js web console and landing page |
| `runner/` | The service that talks to Docker. No dependencies; tests use `node --test` |
| `scanner/` | The job image with OpenTofu, Checkov, Hadolint and Trivy |
| `charts/orbitron/` | Helm chart |
| `e2e/` | Browser tests of the web console with Playwright and axe |
| `docs/` | The documentation. The web console serves the same pages at `/docs` |

## Set up

You need Node.js 24.9 or later and Docker.

```bash
npm install && npm install --prefix backend && npm install --prefix frontend
docker compose up -d postgres redis
cp .env.example backend/.env
npm run db:migrate
npm run dev
```

## Checks

Run these before you open a pull request. CI runs the same ones.

```bash
npm run lint                                   # ESLint for both apps
npm --prefix backend exec prettier -- --check "src/**/*.ts" "test/**/*.ts"
npm test                                       # backend unit tests, docs renderer tests and runner tests
npm run build
```

Integration tests need a throw-away PostgreSQL. They wipe every table, so they refuse any database whose name does not contain `test`:

```bash
docker run -d --name orbitron-pg-test -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test \
  -e POSTGRES_DB=orbitron_test -p 127.0.0.1:55432:5432 postgres:16-alpine
export DATABASE_URL=postgresql://test:test@127.0.0.1:55432/orbitron_test
npm --prefix backend run db:migrate
npm --prefix backend run test:integration
```

The runner's end-to-end test uses real Docker and builds two images:

```bash
docker build -t orbitron-scanner:latest scanner
docker build -t orbitron-runner:e2e runner
node runner/e2e.js    # see the header of the file for the environment it expects
```

Changes to how a repository is recognised or built are checked against real projects. The list, each pinned to a commit with the result it should give, is in `runner/real-repositories.js`. It downloads and runs other people's code, so leave it to CI (`real-repositories.yml`) unless your machine holds nothing you would mind losing:

```bash
node runner/real-repositories.js go    # a group (node, static, next, python, go) or part of a repository's name
```

Browser tests (Playwright) need an empty PostgreSQL on port 55433 and both apps built; they start the API and the console themselves. Interface changes should keep them passing, including the accessibility scan and the check that every page fits a 375-pixel phone screen without scrolling sideways:

```bash
docker run -d --name orbitron-e2e-pg -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test \
  -e POSTGRES_DB=orbitron_e2e -p 127.0.0.1:55433:5432 postgres:16-alpine
npm --prefix backend run build
BACKEND_URL=http://127.0.0.1:3101 npm --prefix frontend run build
npm install --prefix e2e && npm --prefix e2e exec -- playwright install chromium
npm run test:e2e
```

The full release test does the same with a runner: it deploys `examples/node-service` of this repository from the console and checks that the app answers. The runner downloads that folder from GitHub at `E2E_REF` (default `main`), so test a branch by pushing it first. With the two images built as above:

```bash
export RUNNER_TOKEN=$(openssl rand -hex 24)
docker run -d --name orbitron-runner-e2e -p 127.0.0.1:4600:4600 -e RUNNER_TOKEN=$RUNNER_TOKEN -e RUNNER_RELEASE=on \
  -e MIRROR_AUTO=off -e PROBE_HOST=host.docker.internal --add-host host.docker.internal:host-gateway \
  -v /var/run/docker.sock:/var/run/docker.sock orbitron-runner:e2e
npm run test:e2e:release    # E2E_REF=<branch> to test a pushed branch
```

The deployment uses the Kubernetes target. With the runner above it runs as a container, and the test checks that the release says the manifests were not applied. To test the release to a cluster instead, as the second CI job does, give the runner a kind cluster ([Self-hosting](docs/self-hosting.md#kubernetes-releases) fills the `orbitron-kube` volume), start it with `-e RUNNER_KUBERNETES=on -e KUBE_VOLUME=orbitron-kube -e KUBE_NETWORK=kind -e KUBE_IMAGES=kind:orbitron` added, and run the test with `E2E_KUBERNETES=on`.

## Documentation

The pages in `docs/` are the documentation in both places: GitHub shows the Markdown, and the web console renders the same files at `/docs` when it is built. Write links between pages as relative `.md` links, as GitHub expects; they become site routes, and links to other repository files point to the repository. Mermaid diagrams are drawn to SVG at build time, so give each one an `accTitle:` line for screen readers.

A new page goes into `PAGES` in `frontend/scripts/build-docs.mjs`, which sets its place in the page list. To check your changes:

```bash
npm --prefix frontend run docs    # stops on a page missing from PAGES, a broken link or an anchor that does not exist
npm --prefix frontend run dev     # renders the docs first, then serves them at http://localhost:3000/docs
```

The web image needs the folder as a named build context: `docker build --build-context docs=./docs frontend`. Docker Compose and the CD workflow pass it already.

## Database changes

Edit `backend/prisma/schema.prisma`, then create a migration against a local database:

```bash
npm --prefix backend run db:migrate:dev -- --name short_description
npm run db:generate      # Prisma 7's migrate dev no longer regenerates the client
```

Commit the generated folder under `backend/prisma/migrations`. CI fails if the schema and the migrations disagree.

## Conventions

- Results are honest. A check that did not run says `NOT RUN`; nothing is filled in to look complete. Keep it that way in new code.
- Anything that reaches Docker goes through the runner's allow-list. The API never gets the socket.
- Outbound addresses a user can set go through `assertPublicUrl` in `backend/src/common/safe-url.ts`.
- Interface text is sentence case, plain and specific. Errors say what happened and how to fix it.
- Formatting is Prettier's; the configs are in each app.

## Pull requests

- One change per pull request, with a description of what changed and how you checked it. The template lists the checks.
- Link the issue it closes, if there is one.
- Security problems go through a private report, not an issue. See [SECURITY.md](SECURITY.md).

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md).
