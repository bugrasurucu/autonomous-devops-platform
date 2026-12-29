import { analyzeRepository, detectStack, parseDirectory, parseRepoRef, RepoAccessError } from './repo-analyzer';

const reader = (files: Record<string, string>) => async (p: string) => (p in files ? files[p] : null);

describe('parseRepoRef', () => {
    it.each([
        ['vercel/next.js', { host: 'github', path: 'vercel/next.js' }],
        ['https://github.com/acme/api.git', { host: 'github', path: 'acme/api' }],
        ['https://github.com/acme/api/tree/main/src', { host: 'github', path: 'acme/api' }],
        ['https://gitlab.com/group/sub/proj', { host: 'gitlab', path: 'group/sub/proj' }],
        ['bitbucket.org/team/repo', { host: 'bitbucket', path: 'team/repo' }],
    ])('parses %s', (input, expected) => {
        expect(parseRepoRef(input)).toEqual(expected);
    });

    it.each(['', 'just-a-name', 'a/b/c', '../etc/passwd', 'acme/..', 'acme/re po'])('rejects %p', (input) => {
        expect(parseRepoRef(input)).toBeNull();
    });

    it('trims trailing slashes and browser suffixes, and answers long input at once', () => {
        expect(parseRepoRef('https://github.com/acme/api///')).toEqual({ host: 'github', path: 'acme/api' });
        expect(parseRepoRef('https://gitlab.com/group/proj/-/blob/main/README.md')).toEqual({ host: 'gitlab', path: 'group/proj' });
        const started = Date.now();
        expect(parseRepoRef('a' + '/'.repeat(100_000) + 'x')).toBeNull();
        expect(parseRepoRef('acme/' + '/tree'.repeat(50_000))).toBeNull();
        expect(Date.now() - started).toBeLessThan(500);
    });
});

describe('parseDirectory', () => {
    it.each([
        [undefined, ''],
        ['', ''],
        ['.', ''],
        ['apps/api', 'apps/api'],
        ['./apps/api/', 'apps/api'],
        [' services/billing-v2 ', 'services/billing-v2'],
    ])('reads %p as %p', (input, expected) => {
        expect(parseDirectory(input)).toBe(expected);
    });

    it.each(['/etc', '../outside', 'apps/../..', 'apps/./api', 'has space', 'a/b/c/d/e/f/g/h/i', 7])('rejects %p', (input) => {
        expect(parseDirectory(input)).toBeNull();
    });

    it('answers a long run of slashes at once', () => {
        const started = Date.now();
        expect(parseDirectory('apps' + '/'.repeat(100_000) + 'x')).toBeNull();
        expect(parseDirectory('apps/api' + '/'.repeat(100_000))).toBe('apps/api');
        expect(Date.now() - started).toBeLessThan(500);
    });
});

describe('detectStack', () => {
    it('reads a Next.js app with pnpm and a pinned Node version', async () => {
        const d = await detectStack(
            ['package.json', 'pnpm-lock.yaml', '.nvmrc', 'app/'],
            reader({
                'package.json': JSON.stringify({ scripts: { build: 'next build', start: 'next start' }, dependencies: { next: '16.0.0', pg: '8' } }),
                '.nvmrc': 'v22.11.0\n',
            }),
        );
        expect(d).toMatchObject({
            runtime: 'node',
            framework: 'Next.js',
            packageManager: 'pnpm',
            runtimeVersion: '22',
            hasBuildScript: true,
            startCommand: 'pnpm start',
            port: 3000,
            databases: ['postgresql'],
        });
    });

    it('takes the port from EXPOSE when the repository has a Dockerfile', async () => {
        const d = await detectStack(
            ['package.json', 'Dockerfile'],
            reader({ 'package.json': '{"scripts":{"start":"node server.js"}}', Dockerfile: 'FROM node:22\nEXPOSE 8081\n' }),
        );
        expect(d).toMatchObject({ hasDockerfile: true, port: 8081, portSource: 'dockerfile' });
    });

    it('reads the Prisma datasource instead of assuming PostgreSQL', async () => {
        const d = await detectStack(
            ['package.json', 'prisma/'],
            reader({
                'package.json': '{"dependencies":{"@prisma/client":"6"}}',
                'prisma/schema.prisma': 'datasource db {\n  provider = "mysql"\n  url = env("X")\n}',
            }),
        );
        expect(d.databases).toEqual(['mysql']);
    });

    it('finds the folder a Vite build writes to', async () => {
        const output = async (config: string | null, build = 'vite build', page = 'index.html') => {
            const files: Record<string, string> = { 'package.json': JSON.stringify({ scripts: { build }, devDependencies: { vite: '8' } }), [page]: '' };
            if (config !== null) files['vite.config.ts'] = config;
            return (await detectStack(Object.keys(files), reader(files))).outputDir;
        };
        expect(await output(null)).toBeNull();
        expect(await output('export default defineConfig({ plugins: [] })')).toBeNull();
        expect(await output('export default defineConfig({\n  build: {\n    outDir: "../backend/app/frontend",\n  },\n})')).toBe('../backend/app/frontend');
        expect(await output("export default { build: { outDir: path.resolve(import.meta.dirname, 'dist', 'public') } }")).toBe('dist/public');
        expect(await output("export default {\n  build: {\n    // outDir: 'old',\n    outDir: 'public'\n  }\n}")).toBe('public');
        expect(await output(null, 'tsc && vite build --outDir out')).toBe('out');
        // Vite's root moves the output with it, and only a project without its page at the top has one
        expect(await output("export default { root: 'client' }", 'vite build', 'client/')).toBe('client/dist');
        expect(await output("export default { root: 'client', build: { outDir: '../out' } }", 'vite build', 'client/')).toBe('out');
        expect(await output("export default { test: { root: 'src' } }")).toBeNull();
        // not a plain path: left to the default instead of guessed
        expect(await output('export default { build: { outDir: process.env.OUT } }')).toBeNull();
        expect(await output("export default { build: { outDir: 'a b; RUN x' } }")).toBeNull();
        expect(await output("export default { build: { outDir: '..' } }")).toBeNull();
    });

    it('treats a Vite app without a start script as a static site', async () => {
        const d = await detectStack(
            ['package.json', 'package-lock.json'],
            reader({ 'package.json': '{"scripts":{"build":"vite build"},"devDependencies":{"vite":"7"}}' }),
        );
        expect(d).toMatchObject({ runtime: 'static', framework: 'Vite', port: 8080 });

        // a server among the development tools (a mock API for tests) does not make it a server; one it runs with does
        const detect = async (pkg: object) =>
            await detectStack(['package.json'], reader({ 'package.json': JSON.stringify({ scripts: { build: 'vite build' }, ...pkg }) }));
        expect(await detect({ devDependencies: { vite: '7', express: '4' } })).toMatchObject({ runtime: 'static', framework: 'Vite' });
        expect(await detect({ dependencies: { express: '4' }, devDependencies: { vite: '7' } })).toMatchObject({ runtime: 'node', framework: 'Express' });
    });

    it('finds the FastAPI module', async () => {
        const d = await detectStack(['requirements.txt', 'main.py'], reader({ 'requirements.txt': 'fastapi[standard]==0.115\npsycopg[binary]\n' }));
        expect(d).toMatchObject({ runtime: 'python', framework: 'FastAPI', entrypoint: 'main:app', databases: ['postgresql'] });
        expect(d.dependencies).toContain('fastapi[standard]');
    });

    it('finds the Django WSGI module next to manage.py', async () => {
        const d = await detectStack(
            ['manage.py', 'requirements.txt', 'shop/', 'static/'],
            reader({ 'requirements.txt': 'Django>=5\n', 'shop/wsgi.py': 'application = 1' }),
        );
        expect(d).toMatchObject({
            framework: 'Django',
            entrypoint: 'shop.wsgi:application',
            startCommand: 'gunicorn shop.wsgi:application --bind 0.0.0.0:8000',
        });
    });

    it('leaves the start command empty when the Flask module cannot be found', async () => {
        const d = await detectStack(['requirements.txt', 'src/'], reader({ 'requirements.txt': 'flask\n' }));
        expect(d).toMatchObject({ framework: 'Flask', entrypoint: null, startCommand: null });
    });

    it('builds a Go service from its only cmd/ package', async () => {
        const d = await detectStack(['go.mod', 'cmd/'], reader({ 'go.mod': 'module x\n\ngo 1.24\n\nrequire github.com/gin-gonic/gin v1.10.0\n' }), async () => [
            'api/',
        ]);
        expect(d).toMatchObject({ runtime: 'go', framework: 'Gin', runtimeVersion: '1.24', entrypoint: './cmd/api', port: 8080 });
    });

    it('knows when a Go program needs a C compiler: the common SQLite driver is written in C', async () => {
        const cgo = async (mod: string) => (await detectStack(['go.mod', 'main.go'], reader({ 'go.mod': `module x\n\ngo 1.21\n\n${mod}\n` }))).cgo;
        expect(await cgo('require gorm.io/driver/sqlite v1.5.7')).toBe(true);
        expect(await cgo('require (\n\tgithub.com/mattn/go-sqlite3 v1.14.22 // indirect\n)')).toBe(true);
        expect(await cgo('require modernc.org/sqlite v1.34.0')).toBe(false);
    });

    it('picks the pnpm that can read the lockfile when the project does not pin one', async () => {
        const version = async (lock: string, pkg: object = {}, extra: Record<string, string> = {}) =>
            (
                await detectStack(
                    ['package.json', 'pnpm-lock.yaml', ...Object.keys(extra)],
                    reader({ 'package.json': JSON.stringify(pkg), 'pnpm-lock.yaml': `lockfileVersion: ${lock}\n`, ...extra }),
                )
            ).packageManagerVersion;
        expect(await version("'9.0'")).toBe('9');
        expect(await version("'6.0'")).toBe('8');
        expect(await version('5.4')).toBe('7');
        // settings in pnpm-workspace.yaml are read from pnpm 10 on
        expect(await version("'9.0'", {}, { 'pnpm-workspace.yaml': 'allowBuilds:\n  esbuild: true\n' })).toBe('10');
        expect(await version("'9.0'", { engines: { pnpm: '>=11' } })).toBe('11');
        expect(await version("'9.0'", { packageManager: 'pnpm@12.3.4+sha512.abc' })).toBe('12.3.4');
        expect(await version("'9.0'", { packageManager: 'pnpm@$(id)' })).toBe('9');
    });

    it('reads the Yarn version the project pins', async () => {
        const version = async (pkg: object) =>
            (await detectStack(['package.json', 'yarn.lock'], reader({ 'package.json': JSON.stringify(pkg) }))).packageManagerVersion;
        expect(await version({ packageManager: 'yarn@3.6.1' })).toBe('3.6.1');
        expect(await version({})).toBeNull();
    });

    it('does not release a development server when the project has another way to start', async () => {
        const start = async (scripts: Record<string, string>, deps: object = {}) =>
            (await detectStack(['package.json', 'src/'], reader({ 'package.json': JSON.stringify({ scripts, dependencies: deps }), 'src/index.js': 'x' })))
                .startCommand;
        const next = { next: '15' };
        expect(await start({ start: 'next dev', serve: 'next start', build: 'next build' }, next)).toBe('npm run serve');
        expect(await start({ start: 'next start -p 3000', serve: 'next start' }, next)).toBe('npm start');
        expect(await start({ start: 'nodemon src/index.js' }, { express: '4' })).toBe('node src/index.js');
        expect(await start({ start: 'node src/index.js' }, { express: '4' })).toBe('npm start');
        // nothing better is known: the project's own command stays
        expect(await start({ start: 'next dev' }, next)).toBe('npm start');
    });

    it('takes pnpm-workspace.yaml for a monorepo only when it lists packages, since pnpm keeps plain settings there too', async () => {
        const detect = async (workspace: string) =>
            (
                await detectStack(
                    ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'],
                    reader({ 'package.json': '{"scripts":{"start":"node server.js"}}', 'pnpm-workspace.yaml': workspace }),
                )
            ).monorepo;
        expect(await detect('allowBuilds:\n  esbuild: true\n')).toBe(false);
        expect(await detect('shellEmulator: true\npackages: []\n')).toBe(false);
        expect(await detect('packages:\n\ncatalogs:\n  - x\n')).toBe(false);
        expect(await detect("packages:\n  # services\n  - 'apps/*'\n")).toBe(true);
        expect(await detect("packages: ['apps/*']\n")).toBe(true);
    });

    it('starts a file that exists when package.json has no start script', async () => {
        const detect = async (files: string[], pkg: object, contents: Record<string, string> = {}) =>
            (await detectStack(['package.json', ...files], reader({ 'package.json': JSON.stringify(pkg), ...contents }))).startCommand;
        const dependencies = { express: '5' };
        // npm's own rule for a missing start script
        expect(await detect(['server.js'], { dependencies })).toBe('node server.js');
        expect(await detect(['index.js'], { dependencies, main: './index.js' })).toBe('node index.js');
        expect(await detect(['lib/'], { dependencies, main: 'lib' }, { 'lib/index.js': '1' })).toBe('node lib/index.js');
        // "main" is what `npm init` wrote; the dev script shows the file that is really run
        expect(await detect(['src/'], { dependencies, main: 'index.js', scripts: { dev: 'nodemon -L src/index.js' } }, { 'src/index.js': '1' })).toBe(
            'node src/index.js',
        );
        expect(await detect(['src/'], { dependencies, main: 'index.js' })).toBeNull();
        // a build writes the file, so it is not in the repository
        expect(await detect(['src/'], { dependencies, main: 'dist/main.js', scripts: { build: 'tsc' } })).toBe('node dist/main.js');
    });

    it('prefers start:prod, because the start script of a new NestJS project needs a development tool', async () => {
        const scripts = { build: 'nest build', start: 'nest start', 'start:prod': 'node dist/main' };
        const files = { 'package.json': JSON.stringify({ scripts, dependencies: { '@nestjs/core': '12' }, devDependencies: { '@nestjs/cli': '12' } }) };
        expect((await detectStack(['package.json', 'pnpm-lock.yaml'], reader(files))).startCommand).toBe('pnpm run start:prod');
    });

    it('notes scripts that run during an install, because they may need more than the manifest', async () => {
        const detect = async (scripts: object) => (await detectStack(['package.json'], reader({ 'package.json': JSON.stringify({ scripts }) }))).installScripts;
        expect(await detect({ start: 'node .', postinstall: 'prisma generate' })).toBe(true);
        expect(await detect({ start: 'node .' })).toBe(false);
    });

    it('takes an open-ended engines range as a minimum, not as the version to run', async () => {
        const detect = async (node: string) =>
            (await detectStack(['package.json'], reader({ 'package.json': JSON.stringify({ engines: { node } }) }))).runtimeVersion;
        expect(await detect('>=18')).toBeNull();
        expect(await detect('>=24.1')).toBe('24');
        expect(await detect('20.x')).toBe('20');
    });

    it('reads .python-version past its comments', async () => {
        const d = await detectStack(
            ['requirements.txt', '.python-version', 'main.py'],
            reader({ 'requirements.txt': 'fastapi\n', '.python-version': '# The version to use, not 2.7.\n\n3.13\n' }),
        );
        expect(d.runtimeVersion).toBe('3.13');
    });

    it('finds the application object in an app package, by the name it has there', async () => {
        const d = await detectStack(
            ['requirements.txt', 'app/'],
            reader({ 'requirements.txt': 'fastapi\n', 'app/main.py': 'from fastapi import FastAPI\n\napi: FastAPI = FastAPI(title="x")\n' }),
        );
        expect(d).toMatchObject({ entrypoint: 'app.main:api', startCommand: 'uvicorn app.main:api --host 0.0.0.0 --port 8000' });
        const flask = await detectStack(['requirements.txt', 'app.py'], reader({ 'requirements.txt': 'flask\n', 'app.py': 'server = Flask(__name__)\n' }));
        expect(flask.entrypoint).toBe('app:server');
    });

    it('builds a Go program whose main package is not in main.go', async () => {
        const mod = { 'go.mod': 'module x\n\ngo 1.24\n' };
        const d = await detectStack(
            ['go.mod', 'doc.go', 'hello.go'],
            reader({ ...mod, 'doc.go': '// Package main is ...\npackage main\n', 'hello.go': 'package main\n' }),
        );
        expect(d.entrypoint).toBe('.');
        const library = await detectStack(['go.mod', 'x.go', 'x_test.go'], reader({ ...mod, 'x.go': 'package x\n', 'x_test.go': 'package main\n' }));
        expect(library.entrypoint).toBeNull();
    });

    describe('Bun', () => {
        const detect = (pkg: object, files: string[] = [], contents: Record<string, string> = {}) =>
            detectStack(['package.json', 'bun.lock', ...files], reader({ 'package.json': JSON.stringify(pkg), ...contents }));

        it('reads an Elysia service that has only a development script', async () => {
            const d = await detect({ module: 'src/index.js', scripts: { dev: 'bun run --watch src/index.ts' }, dependencies: { elysia: 'latest' } }, ['src/'], {
                'src/index.ts': 'x',
            });
            expect(d).toMatchObject({
                runtime: 'node',
                framework: 'Elysia',
                packageManager: 'bun',
                startCommand: 'bun src/index.ts',
                startNeeds: 'bun',
                port: 3000,
            });
        });

        it('starts the TypeScript file package.json names, when it exists', async () => {
            expect((await detect({ module: 'index.ts' }, ['index.ts'])).startCommand).toBe('bun index.ts');
            expect((await detect({ module: 'index.ts' })).startCommand).toBeNull();
        });

        it('does not release a watcher', async () => {
            for (const start of ['bun --watch src/index.ts', 'bun run --hot src/index.ts']) {
                expect((await detect({ scripts: { start } }, ['src/'], { 'src/index.ts': 'x' })).startCommand).toBe('bun src/index.ts');
            }
        });

        it('knows what the start script needs: Bun alone, a tool that runs on Node.js as well, or no Bun at all', async () => {
            const needs = async (start: string) => (await detect({ scripts: { start } })).startNeeds;
            expect(await needs('bun run src/server/index.ts')).toBe('bun');
            expect(await needs('NODE_ENV=production bun dist/index.js')).toBe('bun');
            expect(await needs('bun next start')).toBe('bun+node');
            expect(await needs('bun run migrate && bun src/index.ts')).toBe('bun+node');
            expect(await needs('next start')).toBe('node');
            expect(await needs('node dist/index.js')).toBe('node');
        });

        it('reads the version the project pins, and takes a project without a lockfile for Bun when it says so', async () => {
            const pinned = await detectStack(['package.json'], reader({ 'package.json': '{"packageManager":"bun@1.3.5","scripts":{"start":"bun index.ts"}}' }));
            expect(pinned).toMatchObject({ packageManager: 'bun', packageManagerVersion: '1.3.5' });
            expect((await detect({ scripts: { start: 'bun index.ts' } })).packageManagerVersion).toBeNull();
        });

        it('knows a Bun project without a lockfile by its scripts or its types', async () => {
            const manager = async (pkg: object, files: string[] = []) =>
                (await detectStack(['package.json', ...files], reader({ 'package.json': JSON.stringify(pkg) }))).packageManager;
            expect(await manager({ scripts: { dev: 'bun run --hot src/index.ts' } })).toBe('bun');
            expect(await manager({ scripts: { start: 'NODE_ENV=production bun index.ts' } })).toBe('bun');
            expect(await manager({ devDependencies: { '@types/bun': 'latest' } })).toBe('bun');
            expect(await manager({ scripts: { dev: 'node index.js' } })).toBe('npm');
            // a lockfile decides
            expect(await manager({ scripts: { dev: 'bun index.ts' } }, ['package-lock.json'])).toBe('npm');
        });

        it('does not start a program with Bun when another package manager installs it, since the image has no Bun', async () => {
            const start = async (scripts: Record<string, string>) =>
                (await detectStack(['package.json', 'package-lock.json', 'src/'], reader({ 'package.json': JSON.stringify({ scripts }), 'src/index.ts': 'x' })))
                    .startCommand;
            expect(await start({ dev: 'bun --watch src/index.ts' })).toBeNull();
            expect(await start({ start: 'bun --watch src/index.ts' })).toBe('npm start');
        });

        it('leaves other package managers as they were', async () => {
            const d = await detectStack(['package.json', 'package-lock.json'], reader({ 'package.json': '{"scripts":{"start":"node index.js"}}' }));
            expect(d.startNeeds).toBeUndefined();
        });
    });

    describe('Java', () => {
        const dependency = (group: string, artifact: string, scope?: string) =>
            `<dependency><groupId>${group}</groupId><artifactId>${artifact}</artifactId>${scope ? `<scope>${scope}</scope>` : ''}</dependency>`;
        const PLUGIN = '<build><plugins><plugin><artifactId>spring-boot-maven-plugin</artifactId></plugin></plugins></build>';
        const pom = (boot: string, body: string) =>
            `<project><parent><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-parent</artifactId><version>${boot}</version></parent>${body}</project>`;
        const maven = (text: string) => detectStack(['pom.xml', 'mvnw', 'src/'], reader({ 'pom.xml': text }));
        const gradle = (text: string, files: Record<string, string> = {}, wrapper: string[] = ['gradle-wrapper.jar', 'gradle-wrapper.properties']) =>
            detectStack(
                ['build.gradle.kts', 'gradlew', 'gradle/', 'src/', ...Object.keys(files).filter((f) => !f.includes('/'))],
                reader({ 'build.gradle.kts': text, ...files }),
                async (dir) => (dir === 'gradle/wrapper' ? wrapper : []),
            );
        const BOOT = 'plugins {\n    java\n    id("org.springframework.boot") version "4.2.0"\n}\n';

        it('reads a Spring Boot project built with Maven', async () => {
            const d = await maven(pom('4.2.0', `<properties><java.version>21</java.version></properties>${PLUGIN}`));
            expect(d).toMatchObject({
                runtime: 'java',
                framework: 'Spring Boot',
                runtimeVersion: '21',
                packageManager: 'maven',
                port: 8080,
                entrypoint: 'target/*.jar',
                databases: [],
                monorepo: false,
            });
            expect((await maven(pom('3.5.0', `<packaging>war</packaging>${PLUGIN}`))).entrypoint).toBe('target/*.war');
        });

        it('takes the Java version from the compiler settings, or from what the Spring Boot release asks for', async () => {
            const version = async (boot: string, properties: string) =>
                (await maven(pom(boot, `<properties>${properties}</properties>${PLUGIN}`))).runtimeVersion;
            expect(await version('2.7.18', '<java.version>1.8</java.version>')).toBe('8');
            expect(await version('3.5.0', '<maven.compiler.release>25</maven.compiler.release>')).toBe('25');
            expect(await version('3.5.0', '<java.release>${maven.compiler.release}</java.release>')).toBe('17');
            expect(await version('2.7.18', '')).toBe('8');
        });

        it('needs a database server only when the program has no embedded database of its own', async () => {
            const databases = async (...dependencies: string[]) =>
                (await maven(pom('4.2.0', `<dependencies>${dependencies.join('')}</dependencies>${PLUGIN}`))).databases;
            const postgres = dependency('org.postgresql', 'postgresql', 'runtime');
            const mysql = dependency('com.mysql', 'mysql-connector-j', 'runtime');
            expect(await databases(postgres)).toEqual(['postgresql']);
            expect(await databases(dependency('com.h2database', 'h2', 'test'), mysql)).toEqual(['mysql']);
            expect(await databases(dependency('com.h2database', 'h2', 'runtime'), postgres, mysql)).toEqual([]);
            expect(
                await databases(
                    dependency('org.springframework.boot', 'spring-boot-starter-data-redis'),
                    dependency('org.testcontainers', 'postgresql', 'test'),
                ),
            ).toEqual(['redis']);
        });

        it('reads a Spring Boot project built with Gradle, in both of its languages', async () => {
            const kotlin = await gradle(
                `${BOOT}java { toolchain { languageVersion = JavaLanguageVersion.of(21) } }\ndependencies {\n    runtimeOnly("org.postgresql:postgresql")\n    testRuntimeOnly("com.h2database:h2")\n}\n`,
            );
            expect(kotlin).toMatchObject({
                runtime: 'java',
                framework: 'Spring Boot',
                runtimeVersion: '21',
                packageManager: 'gradle',
                gradleWrapper: true,
                entrypoint: 'build/libs/*.jar',
                databases: ['postgresql'],
                monorepo: false,
            });
            const groovy = await detectStack(
                ['build.gradle', 'src/'],
                reader({ 'build.gradle': "plugins {\n    id 'org.springframework.boot' version '2.6.3'\n}\nsourceCompatibility = '11'\n" }),
            );
            expect(groovy).toMatchObject({ framework: 'Spring Boot', runtimeVersion: '11', gradleWrapper: false });
            // the script without its jar cannot run
            expect((await gradle(BOOT, {}, ['gradle-wrapper.properties'])).gradleWrapper).toBe(false);
        });

        it('takes the Java version from any of the ways Gradle has to give it', async () => {
            const version = async (line: string) => (await gradle(BOOT + line)).runtimeVersion;
            expect(await version('kotlin { jvmToolchain(17) }')).toBe('17');
            expect(await version('java.sourceCompatibility = JavaVersion.VERSION_1_8')).toBe('8');
            expect(await version('java { sourceCompatibility = JavaVersion.VERSION_21 }')).toBe('21');
            expect(await version('')).toBe('17');
        });

        it('finds the Spring Boot plugin in a version catalog', async () => {
            const catalog = '[plugins]\nspring-boot = { id = "org.springframework.boot", version = "4.2.0" }\n';
            const d = await gradle('plugins {\n    alias(libs.plugins.spring.boot)\n}\n', { 'gradle/libs.versions.toml': catalog });
            expect(d).toMatchObject({ framework: 'Spring Boot', entrypoint: 'build/libs/*.jar' });
        });

        it('reads a Quarkus project', async () => {
            const d = await maven(
                '<project><properties><maven.compiler.release>21</maven.compiler.release></properties><build><plugins><plugin><artifactId>quarkus-maven-plugin</artifactId></plugin></plugins></build></project>',
            );
            expect(d).toMatchObject({ framework: 'Quarkus', runtimeVersion: '21', entrypoint: 'target/quarkus-app' });
            expect((await gradle('plugins {\n    java\n    id("io.quarkus")\n}\n')).entrypoint).toBe('build/quarkus-app');
        });

        it('takes a build of several modules for a monorepo', async () => {
            expect((await maven(pom('4.2.0', `<packaging>pom</packaging><modules><module>api</module></modules>`))).monorepo).toBe(true);
            expect((await maven(pom('4.2.0', `<!-- <modules><module>api</module></modules> -->${PLUGIN}`))).monorepo).toBe(false);
            const settings = async (text: string) => (await gradle(BOOT, { 'settings.gradle.kts': text })).monorepo;
            expect(await settings('rootProject.name = "shop"\ninclude(":api", ":web")\n')).toBe(true);
            expect(await settings('pluginManagement {\n    includeBuild("build-logic")\n}\nrootProject.name = "shop"\n')).toBe(false);
        });

        it('does not claim to know how to run anything else', async () => {
            expect(await maven('<project><artifactId>library</artifactId></project>')).toMatchObject({ runtime: 'java', framework: null, entrypoint: null });
            // without the plugin the jar holds only the project's own classes
            expect(await maven(pom('4.2.0', ''))).toMatchObject({ framework: 'Spring Boot', entrypoint: null });
        });
    });

    it('notes a .dockerignore that leaves out the sources, written for a build outside the image', async () => {
        const detect = async (ignore: string | null) =>
            (
                await detectStack(
                    ['pom.xml', ...(ignore === null ? [] : ['.dockerignore'])],
                    reader({ 'pom.xml': '<project/>', ...(ignore === null ? {} : { '.dockerignore': ignore }) }),
                )
            ).dockerignoreAll;
        expect(await detect('*\n!target/*-runner.jar\n!target/quarkus-app/\n')).toBe(true);
        expect(await detect('# only the build\n\n**\n!dist\n')).toBe(true);
        expect(await detect('node_modules\n*.log\n')).toBe(false);
        expect(await detect(null)).toBe(false);
    });

    it('says unknown instead of guessing', async () => {
        const d = await detectStack(['README.md', 'LICENSE'], reader({}));
        expect(d).toMatchObject({ runtime: 'unknown', framework: null, databases: [] });
    });
});

describe('analyzeRepository', () => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

    it('reads a GitHub repository through the API, with the token when given', async () => {
        const calls: Array<{ url: string; auth?: string }> = [];
        const fake = (async (url: string, init: any) => {
            calls.push({ url, auth: init?.headers?.Authorization });
            if (url.endsWith('/repos/acme/api')) return json({ default_branch: 'trunk', description: 'API' });
            if (url.includes('/commits/trunk')) return json({ sha: 'abc123' });
            if (url.includes('/contents/?ref=trunk') || url.endsWith('/contents/?ref=trunk'))
                return json([
                    { name: 'package.json', type: 'file' },
                    { name: 'src', type: 'dir' },
                ]);
            if (url.includes('/contents/package.json')) return new Response('{"scripts":{"start":"node index.js"},"dependencies":{"express":"5"}}');
            return new Response('', { status: 404 });
        }) as unknown as typeof fetch;

        const a = await analyzeRepository('https://github.com/acme/api', { token: 't0ken', fetchImpl: fake });
        expect(a).toMatchObject({
            host: 'github',
            repo: 'acme/api',
            ref: 'trunk',
            commit: 'abc123',
            framework: 'Express',
            rootFiles: ['package.json', 'src/'],
        });
        expect(calls.every((c) => c.auth === 'Bearer t0ken')).toBe(true);
    });

    it('fails with a clear error for a missing repository instead of inventing a stack', async () => {
        const fake = (async () => new Response('', { status: 404 })) as unknown as typeof fetch;
        await expect(analyzeRepository('acme/missing', { fetchImpl: fake })).rejects.toThrow(RepoAccessError);
    });

    it('names a used-up rate limit as such, with its reset time, instead of calling it access denied', async () => {
        const limited = (async () =>
            new Response('{"message":"API rate limit exceeded"}', {
                status: 403,
                headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Date.UTC(2026, 11, 18, 20, 5) / 1000) },
            })) as unknown as typeof fetch;
        await expect(analyzeRepository('acme/api', { fetchImpl: limited })).rejects.toThrow(/rate limit is used up; it resets at 20:05 UTC/);

        const denied = (async () => new Response('', { status: 403 })) as unknown as typeof fetch;
        await expect(analyzeRepository('acme/api', { fetchImpl: denied })).rejects.toThrow(/access denied \(403\)/);
    });

    it('stops when a file cannot be read, rather than analyze a partial repository', async () => {
        const fake = async (url: string) => {
            if (url.endsWith('/repos/acme/api')) return json({ default_branch: 'main', description: '' });
            if (url.includes('/commits/main')) return json({ sha: 'abc' });
            if (url.includes('/contents/?ref=main')) return json([{ name: 'package.json', type: 'file' }]);
            return new Response('', { status: 429, headers: { 'retry-after': '60' } });
        };
        await expect(analyzeRepository('acme/api', { fetchImpl: fake })).rejects.toThrow(/rate limit is used up/);
    });

    it('analyzes one folder of a monorepo, reading its files under that path', async () => {
        const urls: string[] = [];
        const fake = async (url: string) => {
            urls.push(url);
            if (url.endsWith('/repos/acme/mono')) return json({ default_branch: 'main', description: '', private: false });
            if (url.includes('/commits/main')) return json({ sha: 'def456' });
            if (url.includes('/contents/?ref=main'))
                return json([
                    { name: 'package.json', type: 'file' },
                    { name: 'apps', type: 'dir' },
                ]);
            if (url.includes('/contents/apps/api?ref=main')) return json([{ name: 'package.json', type: 'file' }]);
            if (url.includes('/contents/apps/api/package.json')) return new Response('{"scripts":{"start":"node server.js"},"dependencies":{"fastify":"5"}}');
            if (url.includes('/contents/package.json')) return new Response('{"workspaces":["apps/*"]}');
            return new Response('', { status: 404 });
        };

        const a = await analyzeRepository('acme/mono', { directory: 'apps/api/', fetchImpl: fake });
        expect(a).toMatchObject({ directory: 'apps/api', private: false, framework: 'Fastify', monorepo: false, rootFiles: ['package.json'] });
        expect(urls.some((u) => u.includes('/contents/package.json'))).toBe(false);

        await expect(analyzeRepository('acme/mono', { directory: 'apps/web', fetchImpl: fake })).rejects.toThrow(/no folder "apps\/web" on "main"/);
        await expect(analyzeRepository('acme/mono', { directory: '../x', fetchImpl: fake })).rejects.toThrow(/not a folder of the repository/);
    });

    it('reads public repositories with the operator token, and never private ones', async () => {
        const seen: Array<string | undefined> = [];
        const repo = (isPrivate: boolean) =>
            (async (url: string, init: any) => {
                seen.push(init?.headers?.Authorization);
                if (/\/repos\/acme\/(api|secret)$/.test(url)) return json({ default_branch: 'main', description: '', private: isPrivate });
                if (url.includes('/commits/main')) return json({ sha: 'abc' });
                if (url.includes('/contents/?ref=main')) return json([{ name: 'Dockerfile', type: 'file' }]);
                if (url.includes('/contents/Dockerfile')) return new Response('FROM nginx\nEXPOSE 80\n');
                return new Response('', { status: 404 });
            }) as unknown as typeof fetch;

        const a = await analyzeRepository('acme/api', { publicToken: 'ops', fetchImpl: repo(false) });
        expect(a.private).toBe(false);
        expect(seen.every((h) => h === 'Bearer ops')).toBe(true);

        await expect(analyzeRepository('acme/secret', { publicToken: 'ops', fetchImpl: repo(true) })).rejects.toThrow(/is private. Connect a GitHub account/);

        seen.length = 0;
        await analyzeRepository('acme/secret', { token: 'mine', publicToken: 'ops', fetchImpl: repo(true) });
        expect(seen.every((h) => h === 'Bearer mine')).toBe(true);
    });

    it('rejects input that is not a repository', async () => {
        await expect(analyzeRepository('not a repo')).rejects.toThrow(/not a repository reference/);
    });
});
