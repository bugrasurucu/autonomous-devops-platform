import type { RepoAnalysis } from '../repo-analyzer';
import { generateBundle, infraFilesForJobs, resolveTarget, toSlug } from './index';
import { ACTIONS } from './workflow';
import { sizing } from '../cost';

const base: RepoAnalysis = {
    host: 'github',
    repo: 'acme/Shop-API',
    ref: 'main',
    commit: '0123456789abcdef',
    description: '',
    rootFiles: ['package.json', 'package-lock.json', 'src/'],
    runtime: 'node',
    framework: 'Express',
    runtimeVersion: null,
    packageManager: 'npm',
    port: 3000,
    portSource: 'framework-default',
    hasDockerfile: false,
    dockerfile: null,
    hasDockerignore: false,
    hasBuildScript: true,
    startCommand: 'npm start',
    entrypoint: null,
    databases: [],
    dependencies: ['express'],
    envKeys: [],
    monorepo: false,
};
const target = { projectName: 'Shop API', provider: 'aws' as const, region: 'us-east-1', environment: 'production' };
const file = (b: ReturnType<typeof generateBundle>, path: string) => b.files.find((f) => f.path === path)?.content ?? '';

describe('resolveTarget', () => {
    it.each([
        ['us-east-1', undefined, { provider: 'aws', region: 'us-east-1' }],
        ['gcp:europe-west1', undefined, { provider: 'gcp', region: 'europe-west1' }],
        ['gcp-europe-west1', undefined, { provider: 'gcp', region: 'europe-west1' }],
        ['azure-westeurope', undefined, { provider: 'azure', region: 'westeurope' }],
        ['k8s-default', undefined, { provider: 'kubernetes', region: 'default' }],
        ['eu-central-1', 'aws', { provider: 'aws', region: 'eu-central-1' }],
        ['nonsense', 'gcp', { provider: 'gcp', region: 'europe-west1' }],
    ])('%s (%s)', (region, provider, expected) => {
        expect(resolveTarget(region, provider)).toEqual(expected);
    });

    it.each([
        ['eastus', 'azure'],
        ['westeurope', 'azure'],
        ['centralus', 'azure'],
        ['northeurope', 'azure'],
        ['uksouth', 'azure'],
        ['southcentralus', 'azure'],
        ['eastus2', 'azure'],
        ['mars', 'aws'],
    ])('guesses the provider of %s as %s', (region, provider) => {
        expect(resolveTarget(region)).toEqual({ provider, region: provider === 'azure' ? region : 'us-east-1' });
    });

    it('answers a long made-up region at once', () => {
        const started = Date.now();
        expect(resolveTarget('a'.repeat(100_000) + '!').provider).toBe('aws');
        expect(Date.now() - started).toBeLessThan(500);
    });
});

describe('toSlug', () => {
    it('makes names that every cloud accepts', () => {
        expect(toSlug('Shop API')).toBe('shop-api');
        expect(toSlug('123 Go!')).toBe('app-123-go');
        const long = toSlug('a-very-long-project-name-for-testing');
        expect(long.length).toBeLessThanOrEqual(20);
        expect(long).toMatch(/^[a-z][a-z0-9-]*[a-z0-9]$/);
    });
});

describe('generateBundle', () => {
    it('generates a Dockerfile only when the repository has none, and keeps the user one untouched otherwise', () => {
        const generated = generateBundle(base, target);
        expect(generated.dockerfile.origin).toBe('generated');
        expect(file(generated, 'Dockerfile')).toMatch(/FROM node:22-alpine AS build[\s\S]*RUN npm ci[\s\S]*USER 1000[\s\S]*HEALTHCHECK/);

        const own = generateBundle({ ...base, hasDockerfile: true, dockerfile: 'FROM scratch\n', hasDockerignore: true }, target);
        expect(own.files.find((f) => f.path === 'Dockerfile')).toMatchObject({ origin: 'repository', content: 'FROM scratch\n' });
        expect(own.files.some((f) => f.path === '.dockerignore')).toBe(false);
    });

    it('runs a pnpm or Yarn project with npm, the only package manager in the final image', () => {
        for (const [packageManager, lock] of [
            ['pnpm', 'pnpm-lock.yaml'],
            ['yarn', 'yarn.lock'],
        ]) {
            const b = generateBundle({ ...base, packageManager, startCommand: `${packageManager} start`, rootFiles: ['package.json', lock] }, target);
            const [build, final] = file(b, 'Dockerfile').split(/\n\nFROM /);
            expect(build).toContain(`${packageManager} run build`);
            expect(final).toContain('CMD ["npm", "start"]');
            expect(final).not.toContain(packageManager);
        }
        const prod = generateBundle(
            { ...base, packageManager: 'pnpm', startCommand: 'pnpm run start:prod', rootFiles: ['package.json', 'pnpm-lock.yaml'] },
            target,
        );
        expect(file(prod, 'Dockerfile')).toContain('CMD ["npm", "run", "start:prod"]');
    });

    it('starts the file the analysis found when there is no start script', () => {
        expect(file(generateBundle({ ...base, startCommand: 'node src/index.js' }, target), 'Dockerfile')).toContain('CMD ["node", "src/index.js"]');
    });

    it("installs with the package manager's own settings, and with the sources when install scripts need them", () => {
        const pnpm = { ...base, packageManager: 'pnpm', startCommand: 'pnpm start' };
        const settings = file(
            generateBundle({ ...pnpm, rootFiles: ['.npmrc', 'package.json', 'patches/', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'] }, target),
            'Dockerfile',
        );
        expect(settings).toMatch(/COPY package\.json pnpm-lock\.yaml pnpm-workspace\.yaml \.npmrc \.\/\nCOPY patches \.\/patches\nRUN .*pnpm install/);
        const scripts = file(generateBundle({ ...base, installScripts: true }, target), 'Dockerfile');
        expect(scripts).toMatch(/WORKDIR \/app\nCOPY \. \.\nRUN npm ci/);
        expect(scripts.match(/COPY \. \./g)).toHaveLength(1);
    });

    it('ships the folders a Go program reads at run time, and compiles C code into a static binary when it has some', () => {
        const go = {
            ...base,
            runtime: 'go' as const,
            framework: 'Gin',
            runtimeVersion: '1.24',
            packageManager: 'go',
            port: 8080,
            startCommand: null,
            entrypoint: '.',
        };
        const plain = file(generateBundle({ ...go, rootFiles: ['go.mod', 'go.sum', 'main.go', 'internal/', 'static/', 'templates/'] }, target), 'Dockerfile');
        const [build, final] = plain.split(/\n\nFROM /);
        expect(build).toContain('FROM golang:1.24-alpine AS build');
        expect(build).toContain('CGO_ENABLED=0 go build');
        expect(final).toContain('COPY --from=build /src/static ./static\nCOPY --from=build /src/templates ./templates');
        expect(final).not.toContain('internal');

        const sqlite = file(generateBundle({ ...go, cgo: true, rootFiles: ['go.mod', 'go.sum', 'main.go'] }, target), 'Dockerfile');
        expect(sqlite).toContain('FROM golang:1.24 AS build');
        expect(sqlite).toMatch(/CGO_ENABLED=1 go build .*-extldflags '-static'/);
        expect(sqlite).not.toContain('COPY --from=build /src');
    });

    it('installs the pnpm or Yarn the project works with', () => {
        const install = (a: Partial<RepoAnalysis>) => file(generateBundle({ ...base, startCommand: 'npm start', ...a }, target), 'Dockerfile');
        const pnpm = install({ packageManager: 'pnpm', packageManagerVersion: '9', rootFiles: ['package.json', 'pnpm-lock.yaml'] });
        expect(pnpm).toContain('RUN npm install -g pnpm@9 && pnpm install --frozen-lockfile');
        expect(pnpm).toContain('CI=true pnpm prune --prod');
        // analyses made before the version was recorded
        expect(install({ packageManager: 'pnpm', rootFiles: ['package.json', 'pnpm-lock.yaml'] })).toContain('npm install -g pnpm@10 ');

        const classic = install({ packageManager: 'yarn', rootFiles: ['package.json', 'yarn.lock'] });
        expect(classic).toMatch(/npm install -g --force yarn@1\.\S+ && yarn install --frozen-lockfile/);
        expect(classic).not.toContain('NODE_LINKER');

        // Yarn 2 and later: its own settings and release, and node_modules instead of Plug'n'Play, which only Yarn can run
        for (const berry of [
            install({ packageManager: 'yarn', packageManagerVersion: '3.6.1', rootFiles: ['.yarn/', '.yarnrc.yml', 'package.json', 'yarn.lock'] }),
            install({ packageManager: 'yarn', rootFiles: ['.yarn/', '.yarnrc.yml', 'package.json', 'yarn.lock'] }),
        ]) {
            expect(berry).toContain('ENV YARN_NODE_LINKER=node-modules');
            expect(berry).toContain('COPY package.json yarn.lock .yarnrc.yml ./\nCOPY .yarn ./.yarn');
            expect(berry).toContain('yarn install --immutable');
        }
    });

    it('serves the folder a single-page app is built into', () => {
        const vite = { ...base, runtime: 'static' as const, framework: 'Vite', port: 8080, startCommand: null };
        const served = (a: Partial<RepoAnalysis>) => file(generateBundle({ ...vite, ...a }, target), 'Dockerfile').match(/COPY --from=build (\S+)/)?.[1];
        expect(served({})).toBe('/app/dist');
        expect(served({ framework: 'Create React App' })).toBe('/app/build');
        expect(served({ outputDir: 'client/dist' })).toBe('/app/client/dist');
        expect(served({ outputDir: '../backend/app/frontend' })).toBe('/backend/app/frontend');
    });

    it("lets a Node.js build read the app's variables as secrets, and keeps them out of everything else", () => {
        const variables = ['DATABASE_URL', 'NEXT_PUBLIC_NAME'];
        const next = file(generateBundle(base, { ...target, variables }), 'Dockerfile');
        const [build, final] = next.split(/\n\nFROM /);
        expect(build).toContain(
            [
                'ARG ORBITRON_VARIABLES',
                'RUN --mount=type=secret,id=DATABASE_URL,env=DATABASE_URL \\',
                '    --mount=type=secret,id=NEXT_PUBLIC_NAME,env=NEXT_PUBLIC_NAME \\',
                '    npm run build && npm prune --omit=dev',
            ].join('\n'),
        );
        // the install runs other people's scripts: it does not see them
        expect(build).toMatch(/RUN npm ci --no-audit --no-fund\n/);
        expect(final).not.toMatch(/DATABASE_URL|NEXT_PUBLIC/);

        const vite = { ...base, runtime: 'static' as const, framework: 'Vite', port: 8080, startCommand: null };
        expect(file(generateBundle(vite, { ...target, variables: ['VITE_API'] }), 'Dockerfile')).toMatch(
            /ARG ORBITRON_VARIABLES\nRUN --mount=type=secret,id=VITE_API,env=VITE_API \\\n {4}npm run build\n/,
        );
        // nothing is built, or there is nothing to read: the file stays as it was
        for (const b of [generateBundle({ ...base, hasBuildScript: false }, { ...target, variables }), generateBundle(base, { ...target, variables: [] })]) {
            expect(file(b, 'Dockerfile')).not.toMatch(/--mount|ORBITRON_VARIABLES/);
        }
    });

    it('explains why it cannot build a stack instead of writing a guess', () => {
        const b = generateBundle({ ...base, runtime: 'rust', framework: null, packageManager: 'cargo' }, target);
        expect(b.dockerfile).toEqual({ origin: 'missing', reason: expect.stringMatching(/Add a Dockerfile/) });
        expect(b.files.some((f) => f.path === 'Dockerfile')).toBe(false);
    });

    it('writes AWS infrastructure with remote state kept out of runner jobs', () => {
        const b = generateBundle({ ...base, databases: ['postgresql', 'redis'] }, target);
        expect(b.files.map((f) => f.path)).toEqual(
            expect.arrayContaining([
                'infra/versions.tf',
                'infra/backend.tf',
                'infra/main.tf',
                'infra/service.tf',
                'infra/database.tf',
                '.github/workflows/deploy.yml',
            ]),
        );
        expect(file(b, 'infra/database.tf')).toContain('manage_master_user_password           = true');
        expect(b.notes.join(' ')).toMatch(/redis/);
        const jobs = infraFilesForJobs(b);
        expect(jobs.map((f) => f.name)).not.toContain('backend.tf');
        expect(jobs.every((f) => !f.name.includes('/'))).toBe(true);
    });

    it('protects production resources and relaxes the others', () => {
        expect(file(generateBundle(base, target), 'infra/service.tf')).toContain('enable_deletion_protection = true');
        expect(file(generateBundle(base, { ...target, environment: 'development' }), 'infra/service.tf')).toContain('enable_deletion_protection = false');
    });

    it.each(['gcp', 'azure'] as const)('writes %s infrastructure', (provider) => {
        const b = generateBundle(base, { ...target, provider, region: provider === 'gcp' ? 'europe-west1' : 'westeurope' });
        expect(file(b, 'infra/versions.tf')).toContain(provider === 'gcp' ? 'hashicorp/google' : 'hashicorp/azurerm');
        expect(b.infraDir).toBe('infra');
    });

    it.each(['staging', 'production'])('sizes Cloud Run in %s as the cost estimate prices it', (environment) => {
        const s = sizing('gcp', environment) as { minInstances: number; vcpu: number; memoryGib: number };
        const main = file(generateBundle(base, { ...target, environment, provider: 'gcp', region: 'europe-west1' }), 'infra/main.tf');
        expect(main).toContain(`min_instance_count = ${s.minInstances}`);
        expect(main).toContain(`cpu    = "${s.vcpu}"`);
        expect(main).toContain(`memory = "${s.memoryGib === 1 ? '1Gi' : '512Mi'}"`);
        expect(main).toContain('cpu_idle = false');
    });

    it('writes restricted Kubernetes manifests for the Kubernetes target', () => {
        const b = generateBundle(base, { ...target, provider: 'kubernetes', region: 'default' });
        expect(b.infraDir).toBeNull();
        expect(infraFilesForJobs(b)).toEqual([]);
        const dep = file(b, 'k8s/deployment.yaml');
        expect(dep).toContain('image: ghcr.io/acme/shop-api:0123456789ab');
        expect(dep).toContain('readOnlyRootFilesystem: true');
        expect(dep).toContain('runAsNonRoot: true');
    });

    it('requests on Kubernetes what the cost model charges for', () => {
        for (const environment of ['production', 'staging']) {
            const s = sizing('kubernetes', environment) as { replicas: number; requestVcpu: number; requestGib: number };
            const dep = file(generateBundle(base, { ...target, provider: 'kubernetes', region: 'default', environment }), 'k8s/deployment.yaml');
            expect(dep).toContain(`replicas: ${s.replicas}`);
            expect(dep).toMatch(new RegExp(`requests:\\s+cpu: ${s.requestVcpu * 1000}m\\s+memory: ${s.requestGib * 1024}Mi`));
        }
    });

    it('builds one folder of a monorepo, with a workflow and an image of its own', () => {
        const b = generateBundle({ ...base, directory: 'apps/shop' }, { ...target, provider: 'kubernetes' });
        expect(b.files.map((f) => f.path)).toEqual(expect.arrayContaining(['Dockerfile', '.dockerignore', '.github/workflows/deploy-shop-api.yml']));
        expect(b.image).toBe('ghcr.io/acme/shop-api/shop-api');
        const wf = file(b, '.github/workflows/deploy-shop-api.yml');
        expect(wf).toContain('# Generated by Orbitron for acme/Shop-API, folder apps/shop');
        expect(wf).toContain('name: deploy shop-api');
        expect(wf.match(/^ {6}- "apps\/shop\/\*\*"$/gm)).toHaveLength(2);
        expect(wf).toContain('    working-directory: "apps/shop"');
        expect(wf).toContain('  group: deploy-shop-api-${{ github.ref }}');
        expect(wf.match(/context: apps\/shop$/gm)).toHaveLength(2);
        expect(wf).toContain('scan-ref: apps/shop');
        expect(b.notes.join(' ')).toContain('Built from the folder apps/shop');

        // the root of a repository keeps the plain names
        const root = generateBundle(base, { ...target, provider: 'kubernetes' });
        expect(root.image).toBe('ghcr.io/acme/shop-api');
        const rootWf = file(root, '.github/workflows/deploy.yml');
        expect(rootWf).not.toContain('working-directory');
        expect(rootWf).not.toContain('paths:');
        expect(rootWf).toContain('context: .');
    });

    it('pins every action in the workflow to a commit and uses OIDC', () => {
        for (const provider of ['aws', 'gcp', 'azure', 'kubernetes'] as const) {
            const wf = file(generateBundle(base, { ...target, provider }), '.github/workflows/deploy.yml');
            const uses = [...wf.matchAll(/uses: (\S+)/g)].map((m) => m[1]);
            expect(uses.length).toBeGreaterThan(3);
            for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/);
            expect(wf).toContain('id-token: write');
            expect(wf).toContain('environment: production');
        }
        expect(Object.values(ACTIONS).every((a) => /@[0-9a-f]{40} # v/.test(a))).toBe(true);
    });
});
