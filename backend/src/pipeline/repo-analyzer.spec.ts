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

    it('treats a Vite app without a start script as a static site', async () => {
        const d = await detectStack(
            ['package.json', 'package-lock.json'],
            reader({ 'package.json': '{"scripts":{"build":"vite build"},"devDependencies":{"vite":"7"}}' }),
        );
        expect(d).toMatchObject({ runtime: 'static', framework: 'Vite', port: 8080 });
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
