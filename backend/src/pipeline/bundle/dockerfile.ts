import * as path from 'path';
import { DEFAULT_NODE_MAJOR, type RepoAnalysis } from '../repo-analyzer';
import { lines } from './common';

export type DockerfilePlan = { origin: 'repository'; content: string } | { origin: 'generated'; content: string } | { origin: 'missing'; reason: string };

const has = (files: string[], name: string) => files.some((f) => f.toLowerCase() === name.toLowerCase());

function nodeVersion(a: RepoAnalysis): string {
    const v = Number(a.runtimeVersion);
    return String(v >= 18 ? v : DEFAULT_NODE_MAJOR);
}

interface NodeInstall {
    /** the install, with the files it reads copied first */
    steps: string[];
    prune: string | null;
}

function nodeInstall(a: RepoAnalysis): NodeInstall | null {
    const f = a.rootFiles;
    // scripts that run during an install (prisma generate, patch-package) read other files, so everything goes in first
    const copy = (...manifests: string[]) =>
        a.installScripts
            ? ['COPY . .']
            : [
                  `COPY ${['package.json', ...manifests, '.npmrc'].filter((name) => name === 'package.json' || has(f, name)).join(' ')} ./`,
                  ...(has(f, 'patches/') ? ['COPY patches ./patches'] : []),
              ];
    const rest = a.installScripts ? [] : ['COPY . .'];
    switch (a.packageManager) {
        case 'pnpm':
            return {
                steps: [
                    ...copy('pnpm-lock.yaml', 'pnpm-workspace.yaml', '.pnpmfile.cjs'),
                    `RUN npm install -g pnpm@${a.packageManagerVersion ?? '10'} && pnpm install --frozen-lockfile`,
                    ...rest,
                ],
                // CI=true: with no terminal to ask, pnpm refuses to remove packages otherwise
                prune: 'CI=true pnpm prune --prod',
            };
        case 'yarn': {
            const berry = has(f, '.yarnrc.yml') || Number.parseInt(a.packageManagerVersion ?? '1', 10) >= 2;
            if (!berry)
                return {
                    steps: [...copy('yarn.lock'), 'RUN npm install -g --force yarn@1.22.22 && yarn install --frozen-lockfile', ...rest],
                    prune: null,
                };
            return {
                steps: [
                    '# plain node_modules: the final image starts the app without Yarn',
                    'ENV YARN_NODE_LINKER=node-modules YARN_ENABLE_GLOBAL_CACHE=true',
                    ...copy('yarn.lock', '.yarnrc.yml'),
                    ...(!a.installScripts && has(f, '.yarn/') ? ['COPY .yarn ./.yarn'] : []),
                    // Corepack runs the Yarn release the project names; Node.js images stopped shipping it
                    'RUN npm install -g --force corepack@0 && corepack enable && yarn install --immutable',
                    ...rest,
                ],
                prune: null,
            };
        }
        case 'bun':
            return {
                steps: [
                    ...copy('bun.lock', 'bun.lockb', 'bunfig.toml'),
                    `RUN ${installBun(a)} && bun install${has(f, 'bun.lock') || has(f, 'bun.lockb') ? ' --frozen-lockfile' : ''}`,
                    ...rest,
                ],
                // Bun has no prune, and installing again without development packages would lose what install scripts wrote
                prune: null,
            };
        case 'npm':
            return {
                steps: [
                    ...copy('package-lock.json'),
                    has(f, 'package-lock.json') ? 'RUN npm ci --no-audit --no-fund' : 'RUN npm install --no-audit --no-fund',
                    ...rest,
                ],
                prune: 'npm prune --omit=dev',
            };
        default:
            return null;
    }
}

const bunVersion = (a: RepoAnalysis) => a.packageManagerVersion ?? '1';
const installBun = (a: RepoAnalysis) => `npm install -g bun@${bunVersion(a)}`;

/** The repository, and the folder in it when one service of a monorepo is built, for the header comment. */
const source = (a: RepoAnalysis) => (a.directory ? `${a.repo}/${a.directory}` : a.repo);

const NODE_HEALTHCHECK =
    `HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \\\n` +
    `  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||PORT_VALUE)+'/').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"]`;

/**
 * One RUN for build and prune (hadolint DL3059). The build reads the app's variables as secrets, which stay out of the
 * image and may be missing. Secrets are not part of the build cache's key either, so the runner passes ORBITRON_VARIABLES,
 * a fingerprint of the values: a changed value builds again.
 */
function buildStep(build: string | null, prune: string | null, variables: string[] = []): string[] {
    const cmds = [build, prune].filter(Boolean).join(' && ');
    if (!cmds) return [];
    if (!build || !variables.length) return [`RUN ${cmds}`];
    const mounts = variables.map((name) => `--mount=type=secret,id=${name},env=${name}`);
    return [
        "# the app's variables, for this step only (empty when not given): docker build --secret id=NAME,env=NAME",
        'ARG ORBITRON_VARIABLES',
        `RUN ${[...mounts, cmds].join(' \\\n    ')}`,
    ];
}

function nodeServer(a: RepoAnalysis, port: number, variables?: string[]): string {
    const pm = nodeInstall(a);
    const v = nodeVersion(a);
    const onBun = a.startNeeds === 'bun';
    const withBun = a.startNeeds === 'bun+node';
    // npm is part of the image and runs any project's start script; other package managers exist only in the build stage
    const start = onBun || withBun ? a.startCommand : a.startCommand.replace(/^(?:pnpm|yarn|bun) /, 'npm ');
    return lines(
        '# syntax=docker/dockerfile:1',
        `# Generated by Orbitron for ${a.framework ?? 'Node.js'} (${source(a)}). Review before relying on it in production.`,
        `FROM node:${v}-alpine AS build`,
        'WORKDIR /app',
        ...pm.steps,
        ...buildStep(a.hasBuildScript ? `${a.packageManager} run build` : null, pm.prune, variables),
        '',
        onBun ? `FROM oven/bun:${bunVersion(a)}-alpine` : `FROM node:${v}-alpine`,
        ...(withBun ? [`RUN ${installBun(a)}`] : []),
        `ENV NODE_ENV=production PORT=${port}`,
        'WORKDIR /app',
        'COPY --from=build --chown=1000:1000 /app ./',
        `# the "${onBun ? 'bun' : 'node'}" user of the official image`,
        'USER 1000',
        `EXPOSE ${port}`,
        NODE_HEALTHCHECK.replace('PORT_VALUE', String(port)).replace('"node"', onBun ? '"bun"' : '"node"'),
        `CMD [${start
            .split(' ')
            .map((word) => JSON.stringify(word))
            .join(', ')}]`,
        '',
    );
}

function staticSite(a: RepoAnalysis, variables?: string[]): string {
    const nginx = 'nginxinc/nginx-unprivileged:1.29-alpine';
    const health = 'HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/"]';
    if (a.runtime === 'static' && a.packageManager) {
        const pm = nodeInstall(a);
        const out = path.posix.resolve('/app', a.outputDir ?? (a.framework === 'Create React App' ? 'build' : 'dist'));
        return lines(
            '# syntax=docker/dockerfile:1',
            `# Generated by Orbitron for a ${a.framework} single-page app (${source(a)}).`,
            `FROM node:${nodeVersion(a)}-alpine AS build`,
            'WORKDIR /app',
            ...pm.steps,
            ...buildStep(`${a.packageManager} run build`, null, variables),
            '',
            `FROM ${nginx}`,
            `COPY --from=build ${out} /usr/share/nginx/html`,
            'USER 101',
            'EXPOSE 8080',
            health,
            '',
        );
    }
    return lines(
        '# syntax=docker/dockerfile:1',
        `# Generated by Orbitron for a static site (${source(a)}).`,
        `FROM ${nginx}`,
        'COPY . /usr/share/nginx/html',
        'USER 101',
        'EXPOSE 8080',
        health,
        '',
    );
}

function python(a: RepoAnalysis, port: number): string {
    const v = /^3\.(\d+)$/.test(a.runtimeVersion || '') && Number(a.runtimeVersion.split('.')[1]) >= 9 ? a.runtimeVersion : '3.12';
    const start = a.startCommand.replace(/8000/g, String(port));
    const server = start.split(' ')[0];
    const req = has(a.rootFiles, 'requirements.txt');
    const health =
        `HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \\\n` +
        `  CMD ["python", "-c", "import sys,urllib.request,urllib.error\\ntry: urllib.request.urlopen('http://127.0.0.1:${port}/', timeout=4)\\nexcept urllib.error.HTTPError as e: sys.exit(0 if e.code < 500 else 1)\\nexcept Exception: sys.exit(1)"]`;
    // the server binary must be present; it is added (pinned) only when the project does not declare it
    const declared = a.dependencies.some((d) => d === server || (server === 'uvicorn' && d === 'fastapi[standard]'));
    const serverPkg = server === 'gunicorn' ? 'gunicorn==23.0.0' : 'uvicorn==0.34.3';
    return lines(
        '# syntax=docker/dockerfile:1',
        `# Generated by Orbitron for ${a.framework} (${source(a)}). Review before relying on it in production.`,
        `FROM python:${v}-slim`,
        'ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1',
        'WORKDIR /app',
        req ? 'COPY requirements.txt ./' : 'COPY pyproject.toml ./',
        req ? 'RUN pip install --no-cache-dir -r requirements.txt' : null,
        'COPY . .',
        req ? null : 'RUN pip install --no-cache-dir .',
        declared
            ? 'RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin app'
            : `RUN pip install --no-cache-dir ${serverPkg} \\\n && useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin app`,
        'USER 10001',
        `EXPOSE ${port}`,
        health,
        `CMD ${JSON.stringify(start.split(' '))}`,
        '',
    );
}

/** Folders a Go program usually opens at run time, relative to where it is started. */
const GO_RUNTIME_FOLDERS = ['assets', 'config', 'configs', 'locales', 'migrations', 'public', 'static', 'templates', 'views', 'web'];

function go(a: RepoAnalysis, port: number): string {
    const v = /^1\.\d+$/.test(a.runtimeVersion || '') ? a.runtimeVersion : '1';
    const goSum = has(a.rootFiles, 'go.sum');
    const folders = GO_RUNTIME_FOLDERS.filter((name) => a.rootFiles.includes(`${name}/`));
    const build = a.cgo
        ? // the Debian image has a C compiler; the binary is still static, so the final image stays the same
          `RUN CGO_ENABLED=1 go build -trimpath -tags netgo,osusergo,sqlite_omit_load_extension -ldflags="-s -w -extldflags '-static'" -o /out/app ${a.entrypoint}`
        : `RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/app ${a.entrypoint}`;
    return lines(
        '# syntax=docker/dockerfile:1',
        `# Generated by Orbitron for Go${a.framework ? ` (${a.framework})` : ''} (${source(a)}).`,
        `FROM golang:${v}${a.cgo ? '' : '-alpine'} AS build`,
        'WORKDIR /src',
        goSum ? 'COPY go.mod go.sum ./' : 'COPY go.mod ./',
        'RUN go mod download',
        'COPY . .',
        build,
        '',
        'FROM gcr.io/distroless/static-debian12:nonroot',
        '# checkov:skip=CKV_DOCKER_2: distroless images have no shell or HTTP client; Orbitron probes the port from outside',
        'WORKDIR /home/nonroot',
        'COPY --from=build /out/app /app',
        ...(folders.length ? ['# folders the program may read while it runs; add any other it opens'] : []),
        ...folders.map((name) => `COPY --from=build /src/${name} ./${name}`),
        '# the "nonroot" user of the distroless image',
        'USER 65532:65532',
        `EXPOSE ${port}`,
        'ENTRYPOINT ["/app"]',
        '',
    );
}

/** The Java releases with long-term support, which have current images of the runtime, Maven and Gradle. */
const JAVA_LTS = [8, 11, 17, 21, 25];

/** Any answer below 500 counts, and bash is the one HTTP client that every release of the image has. */
const JAVA_HEALTHCHECK = (port: number) =>
    `HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \\\n` +
    `  CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/${port} && printf 'GET / HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n' >&3 && read -r _ code _ <&3 && [ $code -lt 500 ]"]`;

function java(a: RepoAnalysis, port: number): string {
    const asked = Number(a.runtimeVersion) || 17;
    const v = JAVA_LTS.find((lts) => lts >= asked) ?? asked;
    const quarkus = a.framework === 'Quarkus';
    const file = `app.${a.entrypoint.endsWith('.war') ? 'war' : 'jar'}`;
    const task = `--no-daemon ${quarkus ? 'quarkusBuild' : 'bootJar'}`;
    const build =
        a.packageManager === 'maven'
            ? { image: `maven:3.9-eclipse-temurin-${v}`, first: [], command: 'mvn -B -ntp -DskipTests package' }
            : a.gradleWrapper
              ? {
                    image: `eclipse-temurin:${v}-jdk`,
                    // the wrapper downloads its Gradle release: a layer of its own, kept until the release changes
                    first: ['COPY gradlew ./', 'COPY gradle ./gradle', 'RUN sh ./gradlew --no-daemon --version'],
                    command: `sh ./gradlew ${task}`,
                }
              : { image: `gradle:${v >= 25 ? 9 : 8}-jdk${v}`, first: [], command: `gradle ${task}` };
    return lines(
        '# syntax=docker/dockerfile:1',
        `# Generated by Orbitron for ${a.framework} (${source(a)}). Review before relying on it in production.`,
        `FROM ${build.image} AS build`,
        'WORKDIR /src',
        ...build.first,
        'COPY . .',
        ...(quarkus
            ? [`RUN ${build.command}`]
            : [
                  '# the file with the Spring Boot loader is the one that runs; sources or plain classes may lie next to it',
                  `RUN ${build.command} \\\n && cp "$(grep -l org/springframework/boot/loader ${a.entrypoint})" /${file}`,
              ]),
        '',
        `FROM eclipse-temurin:${v}-jre`,
        `ENV PORT=${port} ${quarkus ? 'QUARKUS_HTTP_PORT' : 'SERVER_PORT'}=${port}`,
        'WORKDIR /app',
        'RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin app \\\n && chown app /app',
        quarkus ? `COPY --from=build /src/${a.entrypoint} ./` : `COPY --from=build /${file} ./`,
        'USER 10001',
        `EXPOSE ${port}`,
        JAVA_HEALTHCHECK(port),
        '# the heap may take 60% of the memory limit; Java needs the rest for classes, threads and buffers',
        `ENTRYPOINT ["java", "-XX:MaxRAMPercentage=60", "-jar", "${quarkus ? 'quarkus-run.jar' : file}"]`,
        '',
    );
}

/** Uses the repository's Dockerfile when there is one; otherwise generates one for the stacks it can build reliably. */
export function planDockerfile(a: RepoAnalysis, port: number, variables?: string[]): DockerfilePlan {
    if (a.hasDockerfile && a.dockerfile) return { origin: 'repository', content: a.dockerfile };
    if (a.monorepo && a.runtime === 'java')
        return {
            origin: 'missing',
            reason: 'This is a build of several modules, which has to run at the root of the repository. Add a Dockerfile that builds the module to deploy.',
        };
    if (a.monorepo)
        return {
            origin: 'missing',
            reason: 'This is a monorepo without a root Dockerfile. Deploy one service by giving its folder as the directory, or add a Dockerfile.',
        };
    switch (a.runtime) {
        case 'node':
            if (!nodeInstall(a))
                return { origin: 'missing', reason: `Package manager "${a.packageManager}" is not supported for generated Dockerfiles. Add a Dockerfile.` };
            if (!a.startCommand)
                return {
                    origin: 'missing',
                    reason: 'package.json has no "start" script, and its "main" entry is not a file in the repository, so there is nothing to run. Add a start script or a Dockerfile.',
                };
            return { origin: 'generated', content: nodeServer(a, port, variables) };
        case 'static':
            if (a.packageManager && !nodeInstall(a))
                return { origin: 'missing', reason: `Package manager "${a.packageManager}" is not supported. Add a Dockerfile.` };
            return { origin: 'generated', content: staticSite(a, variables) };
        case 'python':
            if (!a.startCommand) {
                return {
                    origin: 'missing',
                    reason: a.framework
                        ? `Could not find the ${a.framework} application module (looked for main.py, app.py, server.py or <project>/wsgi.py). Add a Dockerfile.`
                        : 'No FastAPI, Flask or Django dependency found, so the start command is unknown. Add a Dockerfile.',
                };
            }
            return { origin: 'generated', content: python(a, port) };
        case 'go':
            if (!a.entrypoint)
                return { origin: 'missing', reason: 'Could not find the main package (at the root or in a single cmd/<name>). Add a Dockerfile.' };
            return { origin: 'generated', content: go(a, port) };
        case 'java':
            if (!a.entrypoint)
                return {
                    origin: 'missing',
                    reason: 'Found no Spring Boot or Quarkus plugin in the build file, so it is unknown what the build leaves to run. Add a Dockerfile.',
                };
            return { origin: 'generated', content: java(a, port) };
        case 'rust':
            return { origin: 'missing', reason: `Generated Dockerfiles are not offered for ${a.runtime} yet. Add a Dockerfile to the repository.` };
        default:
            return {
                origin: 'missing',
                reason: 'Could not recognise the stack (no package.json, requirements.txt, pyproject.toml, go.mod, pom.xml, build.gradle or index.html). Add a Dockerfile.',
            };
    }
}

export const DOCKERIGNORE = lines(
    '# Generated by Orbitron',
    '.git',
    '.github',
    '**/node_modules',
    '**/__pycache__',
    '**/*.pyc',
    '.venv',
    '.env',
    '.env.*',
    '!.env.example',
    '*.log',
    'coverage',
    '.next/cache',
    'infra/.terraform',
    '',
);
