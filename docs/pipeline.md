# The pipeline

Each deployment runs these stages in order. Each stage belongs to one agent. The checks run whether or not a model is configured; with a model, the agent also reviews the results and writes a short assessment.

| Stage | Agent | What runs | Stops the run when |
|-------|-------|-----------|--------------------|
| Analyze | Analyst | Reads the repository, or one folder of it for a service in a monorepo, through the GitHub, GitLab or Bitbucket API: runtime, framework, port, package manager, databases, existing Dockerfile | The repository cannot be read. No stack is invented |
| Generate | Infrastructure | Writes the bundle once and stores it with the deployment: Dockerfile (only if the repository has none), `.dockerignore`, OpenTofu or manifests, a GitHub Actions workflow | |
| Validate and scan | Delivery | `tofu validate`, Checkov and Hadolint as throw-away container jobs on the runner | IaC is invalid or Hadolint reports an error. Checkov findings are listed for the approver |
| Cost and budget | Cost | Prices the generated architecture (live AWS and Azure prices when enabled, and Google Cloud prices with an API key) | The monthly estimate is above the budget |
| Approval | a person | Production waits here, and so does any run that would change a connected AWS account. Other staging and development runs go straight through | Someone rejects it |
| Provision | Infrastructure | The approved plan in a connected [AWS account](aws-accounts.md), or `tofu apply` against LocalStack when enabled, otherwise `NOT RUN` | Apply fails |
| Build, run and probe | Reliability | The runner downloads the repository at the analyzed commit, builds the image, scans it with Trivy (known vulnerabilities by severity, reported and never blocking), runs it with limits and probes it over HTTP. The Kubernetes target is applied to the runner's cluster from its generated manifests when the runner has one ([Kubernetes releases](configuration.md#kubernetes-releases)) | The build fails, the cluster refuses the manifests, the pods do not become ready, or the app does not answer |

The Trivy image scan is a throw-away job like the other scans: `docker save` is streamed into the scanner image with no network, and Trivy reads the vulnerability database baked into that image when it was built, so every result names the database date. It is `REAL` only when Trivy returned a report. When the runner or scanner image has no Trivy, or the image did not fit in the job's work directory (`IMAGE_SCAN_MB`), the check says `NOT RUN` and why. A scan that timed out or ended without a report gives no verdict, never a clean one.

Scans, the plan, the pull request and the run page all read the same stored bundle. A failed stage is recorded as failed, the stages after it show `NOT RUN`, and a server restart marks an interrupted run as such.

## Generated Dockerfiles

A repository with a Dockerfile is built with that file. For the projects below, Orbitron writes one, with a `Dockerfile.dockerignore` when the repository's own `.dockerignore` leaves out the sources:

| Project | What it looks for | Built with | Runs on |
|---------|-------------------|------------|---------|
| Node.js | A `start` script, or the file in `main` | npm, pnpm or Yarn, in the version the project pins | The Node.js image |
| Bun | A `start` script, or the file in `module`, `main` or the `dev` script | Bun, next to Node.js for the tools that need it | The Bun image. The Node.js image when the start script calls a Node.js tool, such as `bun next start`, or does not use Bun |
| Single-page app | Vite or Create React App, with a `build` script | The project's package manager | nginx |
| Static site | `index.html` | | nginx |
| Python | FastAPI, Flask or Django | pip | The Python image |
| Go | One main package, at the root or in `cmd/` | The Go release in `go.mod` | A distroless image |
| Java or Kotlin | The Spring Boot or Quarkus plugin, in a build of one module | Maven, or the project's own Gradle wrapper | A Java runtime: the first release with long-term support that is not older than the project's Java version |

Every image runs as a user other than root. For anything else, the run says why it has no Dockerfile, and the repository needs its own.

## Variables

An app's environment variables are set on its deployment's page. The API stores them encrypted and sends them to the runner with each start. How they reach the app:

| Where | How |
|-------|-----|
| The app in a container | At start, from a file only the runner can read and removes afterwards, so no value is in a command line |
| The app in Kubernetes | From a Secret in the release's namespace. A changed value replaces the pods |
| The build, with a generated Dockerfile | As build secrets of the build step alone. They are not in the image's layers or history, but a value the build writes into its output, such as a `VITE_` or `NEXT_PUBLIC_` name, is in the app for everyone to read |
| The build, with the repository's own Dockerfile | As build secrets too; the Dockerfile has to ask for them with `RUN --mount=type=secret,id=NAME,env=NAME`. Docker does not count secrets when it looks in its build cache, so a step can keep an earlier value |

- **A change applies with the next start.** Until then the page says the running app does not have it. **Restart** on that page starts a new container of the same image. The watcher's own restarts leave the change waiting, unless it has to start a new container.
- **A rollback brings back an image, not earlier values.** The older image runs with the variables as they are now.
- **Names** have letters, digits and `_`. `PORT` and `PATH` are taken. **Values** are one line of up to 16 KB, 100 variables and 64 KB in all.
- **In logs**, a value of 8 characters or more is replaced by its name in brackets, and so is the password in an address. A value the app has changed, for example by encoding it, is not recognized, and neither is one you replaced while the app still runs with it.

## Approval

A production deployment stops at the approval stage. The approver sees the Checkov findings, the Hadolint warnings and the cost lines before deciding. `apply` and `destroy` are refused unless the deployment is approved, by the API and again by the runner.

## After the release

A watcher probes every running app, every 30 seconds by default. Two failed checks in a row open an incident; the watcher restarts the container, raises the memory limit after an out-of-memory kill, then rolls back to the last healthy image. The incident closes only when the app answers again, and every attempt is recorded as it happened. How each step is chosen: [Architecture](architecture.md#self-healing).

From a deployment you can restart it, roll back to one of its last ten images, run it again from the latest commit, or open a pull request that puts the generated files into your own repository.

## Agents and models

| Agent | Tools |
|-------|-------|
| Analyst | `repo.analyze`, `bundle.show` |
| Infrastructure | `bundle.show`, `scan.validate`, `iac.plan` |
| Delivery | `bundle.show`, `scan.validate`, `scan.checkov`, `scan.hadolint` |
| Cost | `cost.estimate`, `cost.compare`, `bundle.show` |
| Reliability | `release.status`, `release.logs`, `release.restart`, `incidents.list` |

Each agent can be given a model, extra instructions, or be switched off on the Agents page. Without a choice it uses `LLM_MODEL`, or else the default of the first provider with a key: Gemini 3.5 Flash-Lite, Claude Haiku 5.5, GPT-5.6 Luna or the Ollama model. The providers are Gemini, Claude, OpenAI and a local Ollama model; the operator sets keys in the environment, and each user can add their own in Settings, where they are stored encrypted.

A review is short, asks the model for little reasoning and gives up after 45 seconds, so a slow provider never holds a deployment. An overloaded provider is tried again within that time, and a model that does not answer hands the review to its provider's quickest model; the review then says so. Agent runs from the Agents page call real tools in a loop of at most eight steps, and every step is shown live. Each step asks the provider for a JSON reply (Gemini, OpenAI and Ollama have a JSON mode), so a model never answers with a native function call that no tool was declared for.

## What the generated bundle contains

Every target gets a Dockerfile (only when the repository has none), a `.dockerignore` and a GitHub Actions workflow, next to its infrastructure:

| Target | Infrastructure |
|--------|----------------|
| AWS | VPC with public and private subnets, NAT, Application Load Balancer, ECS Fargate, ECR with a lifecycle policy, RDS PostgreSQL when the app needs it, KMS, flow logs, CloudWatch logs |
| Google Cloud | Cloud Run, Artifact Registry, Cloud SQL for PostgreSQL when needed, a dedicated service account |
| Azure | Container Apps, Container Registry, PostgreSQL flexible server in a private network when needed, managed identity, Log Analytics |
| Kubernetes | Namespace, ServiceAccount, Deployment, Service, HorizontalPodAutoscaler, PodDisruptionBudget, NetworkPolicy |

The workflow signs in to the cloud with OIDC (no stored keys), pins every action to a commit, builds with an SBOM, scans the image with Trivy and runs `tofu plan` and `apply` with state in your own bucket. The cloud side is set up once: [Keyless cloud access](keyless-cloud-access.md).

For a service in a monorepo, the deployment names its folder. The analysis reads only that folder, the runner builds it as the image's context, and a pull request puts the generated files there. The workflow is `.github/workflows/deploy-<name>.yml`: it runs only for changes in that folder, its commands run inside it, and the image is published under the service's own name, so each service of the repository can have one.
