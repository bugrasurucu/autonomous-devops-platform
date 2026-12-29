'use strict';
/**
 * Analyzes, builds and starts real open source repositories the way a release does: the API's analyzer reads the
 * repository through GitHub, the API's generator writes the Dockerfile, and a RUNNING runner downloads, builds, starts
 * and probes it. Each repository is pinned to a commit, so a change in the result is a change in this project.
 *   (cd backend && npm ci && npx prisma generate && npm run build)
 *   docker build -t orbitron-runner runner
 *   docker run -d -p 127.0.0.1:4600:4600 -e RUNNER_TOKEN=$T -e RUNNER_RELEASE=on -e PROBE_HOST=host.docker.internal \
 *     --add-host host.docker.internal:host-gateway -v /var/run/docker.sock:/var/run/docker.sock orbitron-runner
 *   RUNNER_TOKEN=$T GITHUB_TOKEN=... node runner/real-repositories.js [group or part of a repository name]
 * These are other people's programs: run it on a machine without secrets, such as a CI runner. GITHUB_TOKEN is only for
 * GitHub's rate limit; it needs no permission beyond public repositories and is not given to the runner or a build.
 */
const fs = require('node:fs');
const path = require('node:path');

const DIST = path.join(__dirname, '..', 'backend', 'dist', 'pipeline');
const { analyzeRepository } = require(path.join(DIST, 'repo-analyzer.js'));
const { generateBundle } = require(path.join(DIST, 'bundle', 'index.js'));

const BASE = process.env.RUNNER_URL || 'http://127.0.0.1:4600';
const TOKEN = process.env.RUNNER_TOKEN;
if (!TOKEN) { console.error('RUNNER_TOKEN is required'); process.exit(2); }
const PORT = 4591;
const STARTUP_MS = 90_000;

/**
 * expect: 'answers'       the image builds and GET / answers below 500, which is what a release calls healthy
 *         'stops'         the image builds; the program stops for want of something only its owner can give, and says so in `log`
 *         'build-fails'   the project cannot be built as given, for the reason in `log`
 *         'no-dockerfile' nothing is generated, for the reason in `log`
 * env: the variables its owner would set; the build and the program get them the way they do from the console
 */
const PROJECTS = [
    { group: 'node', repo: 'nestjs/typescript-starter', commit: '3096ee7ccefed9afab2835f903ea9ad0956d62c5', expect: 'answers' },
    { group: 'node', repo: 'heroku/node-js-getting-started', commit: '8225dc9aa2da5bf03c63b97bf7a05ca9ff3aeb37', expect: 'answers' },
    // it keeps its data in /etc unless SQLITE_DB_LOCATION says otherwise, and the image does not run as root
    { group: 'node', repo: 'docker/getting-started-app', commit: '6b025fc53bc7b9bef435d6b09bcd1da5a871c9cc', expect: 'stops', log: /EACCES: permission denied, mkdir '\/etc\/todos'/ },
    { group: 'node', repo: 'docker/getting-started-app', commit: '6b025fc53bc7b9bef435d6b09bcd1da5a871c9cc', env: { SQLITE_DB_LOCATION: '/tmp/todos/todo.db' }, expect: 'answers' },
    { group: 'static', repo: 'mdn/beginner-html-site', commit: '391e2ebcc3aea8f4d29da78e62b8a049123063f2', expect: 'answers' },
    { group: 'static', repo: 'gabrielecirulli/2048', commit: '478b6ec346e3787f589e4af751378d06ded4cbbc', expect: 'answers' },
    { group: 'static', repo: 'antfu/vitesse-lite', commit: '0b352977755e1f7f6399698e308777760409ca71', expect: 'answers' },
    { group: 'static', repo: 'fastapi/full-stack-fastapi-template', directory: 'frontend', commit: '7578e890e346fad139e34ce8900fd6b72ef7ccb1', expect: 'answers' },
    { group: 'static', repo: 'alan2207/bulletproof-react', directory: 'apps/react-vite', commit: '9506629ed003a561c6627735480cce4994244bb4', expect: 'answers' },
    { group: 'next', repo: 'timlrx/tailwind-nextjs-starter-blog', commit: 'b45bef66b40c63b6f57c15ee8cd090682238df4c', expect: 'answers' },
    // both read their database's address while Next.js builds the pages
    { group: 'next', repo: 'vercel/nextjs-postgres-nextauth-tailwindcss-template', commit: 'fe026711c19ac3ee4589c86a738f59b84e611559', expect: 'build-fails', log: /connection string/ },
    // with an address the build passes and the app asks that address on its first page; there is no database behind this one
    { group: 'next', repo: 'vercel/nextjs-postgres-nextauth-tailwindcss-template', commit: 'fe026711c19ac3ee4589c86a738f59b84e611559', env: { POSTGRES_URL: 'postgresql://app:not-a-password@db.example.com/app', AUTH_SECRET: 'not-a-secret-only-for-this-check', AUTH_TRUST_HOST: 'true' }, expect: 'stops', log: /ENOTFOUND api\.example\.com/ },
    { group: 'next', repo: 'nextjs/saas-starter', commit: '6e33e58b1e553a41fe22e6b941a7229a002de361', expect: 'build-fails', log: /POSTGRES_URL/ },
    { group: 'python', repo: 'heroku/python-getting-started', commit: 'e6575ed49cc08a4ba0fb9e2dff2eb1289eae86cd', expect: 'answers' },
    { group: 'python', repo: 'Azure-Samples/msdocs-python-flask-webapp-quickstart', commit: '1eaf12e0163b5a83e466093c0b8920383c520346', expect: 'answers' },
    { group: 'python', repo: 'Azure-Samples/msdocs-python-fastapi-webapp-quickstart', commit: 'ffd732fe81b3907570ed1322efc70d760adc601f', expect: 'answers' },
    // its own Dockerfile, written for the repository root and not for its folder
    { group: 'python', repo: 'fastapi/full-stack-fastapi-template', directory: 'backend', commit: '7578e890e346fad139e34ce8900fd6b72ef7ccb1', expect: 'build-fails', log: /frontend|bun\.lock/ },
    { group: 'go', repo: 'heroku/go-getting-started', commit: '3a914bfe0d79451d4f7506ef041d3fe0a94fd97c', expect: 'answers' },
    { group: 'go', repo: 'gothinkster/golang-gin-realworld-example-app', commit: 'de2be2ab883217c609a22b3872f200d9fad9cfb9', expect: 'answers' },
    { group: 'go', repo: 'traefik/whoami', commit: '1ce75d01b6978863647da42557a707a479da3a51', expect: 'answers' },
    { group: 'go', repo: 'fastapi/full-stack-fastapi-template', commit: '7578e890e346fad139e34ce8900fd6b72ef7ccb1', expect: 'no-dockerfile', log: /monorepo/ },
    { group: 'java', repo: 'spring-projects/spring-petclinic', commit: '3be767b4d6ebde5e331302c546d31a3e6884737c', expect: 'answers' },
    { group: 'java', repo: 'heroku/java-getting-started', commit: '64f2be1e6035bc7bd39e3a128b4293ba18b49cb5', expect: 'answers' },
    { group: 'java', repo: 'gothinkster/spring-boot-realworld-example-app', commit: 'ee17e31aafe733d98c4853c8b9a74d7f2f6c924a', expect: 'answers' },
    { group: 'java', repo: 'quarkusio/quarkus-quickstarts', directory: 'getting-started', commit: '89a14d405a4b73bf25efaf31ed6f6fff0a56c408', expect: 'answers' },
    { group: 'java', repo: 'thombergs/buckpal', commit: 'dc819c66640be4f42100a622b9e97b1e82ad75a7', expect: 'answers' },
    { group: 'java', repo: 'sdeleuze/spring-kotlin-functional', commit: '026c2cf8c84f4dbb208d966ed7b66c8022946638', expect: 'answers' },
    { group: 'java', repo: 'codecentric/spring-boot-admin', commit: '8d249ff6ea2178d551f42a1be6105f4085543753', expect: 'no-dockerfile', log: /several modules/ },
    // its package.json asks for another TypeScript than its lockfile has
    { group: 'bun', repo: 'WhizUs/bun-starter', commit: 'fc7524b604358342aca25054c5bb39d4abcb11bf', expect: 'build-fails', log: /lockfile had changes, but lockfile is frozen/ },
    { group: 'bun', repo: 'gian-gg/icon-marquee', commit: '8d28a0d1efdc4a9a632fe4f4272e622c5dc5b6bd', env: { APP_NAME: 'Marquee' }, expect: 'answers' },
    { group: 'bun', repo: 'open-rpc/website', commit: '559a49b7b42d00827dc0f842bca8d24455551249', expect: 'answers' },
    { group: 'bun', repo: 'pydantic/logfire-js', directory: 'examples/nextjs-bun', commit: '75039a8bab9287ff809c739834ce4f8aca9bf0fd', expect: 'answers' },
    // Next.js reads its shop's API key while it builds the pages
    { group: 'bun', repo: 'yournextstore/yournextstore', commit: '830dbbdce31ff6807a5fe0d90d4b0e0e40938b04', expect: 'build-fails', log: /Missing YNS_API_KEY environment variable/ },
];

const call = async (method, route, body) => {
    const res = await fetch(BASE + route, {
        method,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(960_000),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
};

/** What happens to one repository: { result, detail, log }. */
const release = async (project, name) => {
    const env = project.env ?? {};
    const analysis = await analyzeRepository(project.repo, { ref: project.commit, directory: project.directory, token: process.env.GITHUB_TOKEN });
    const bundle = generateBundle(analysis, { provider: 'aws', region: 'us-east-1', environment: 'staging', variables: Object.keys(env) });
    if (bundle.dockerfile.origin === 'missing') return { result: 'no-dockerfile', detail: bundle.dockerfile.reason, log: bundle.dockerfile.reason };
    const generated = (file) => bundle.files.find((f) => f.path === file && f.origin === 'generated')?.content;
    const built = await call('POST', '/v1/release', {
        name, host: analysis.host, repo: analysis.repo, ref: project.commit, directory: analysis.directory || undefined,
        tag: project.commit.slice(0, 12), port: PORT, containerPort: analysis.port,
        dockerfile: generated('Dockerfile'), dockerignore: generated('.dockerignore') ?? generated('Dockerfile.dockerignore'), env,
    });
    if (built.status !== 200) return { result: 'error', detail: `the runner answered ${built.status}: ${built.body.error}`, log: '' };
    const how = `${built.body.dockerfile} Dockerfile, ${built.body.buildSeconds}s`;
    if (!built.body.ok) return { result: built.body.stage === 'build' ? 'build-fails' : 'error', detail: `${how}, stopped at ${built.body.stage}`, log: built.body.log, dockerfile: generated('Dockerfile') };

    let probe = {};
    for (const deadline = Date.now() + STARTUP_MS; Date.now() < deadline;) {
        probe = (await call('GET', `/v1/probe?port=${PORT}`)).body;
        if (probe.reachable && probe.status < 500) return { result: 'answers', detail: `${how}, GET / answered ${probe.status}`, log: '' };
        await new Promise((r) => setTimeout(r, 3000));
    }
    const logs = (await call('GET', `/v1/logs?name=${name}&tail=120`)).body;
    return { result: 'stops', detail: `${how}, GET / ${probe.reachable ? `answered ${probe.status}` : 'did not answer'}`, log: [].concat(logs.logs ?? JSON.stringify(logs)).join('\n'), dockerfile: generated('Dockerfile') };
};

(async () => {
    const only = process.argv[2];
    const group = PROJECTS.some((p) => p.group === only);
    const chosen = PROJECTS.filter((p) => !only || (group ? p.group === only : p.repo.includes(only)));
    if (!chosen.length) { console.error(`no project matches "${only}"`); process.exit(2); }
    const rows = [];
    for (const [i, project] of chosen.entries()) {
        const title = project.repo + (project.directory ? `/${project.directory}` : '') + (project.env ? ` with ${Object.keys(project.env).join(', ')}` : '');
        const name = `orbitron-live-real${i}${Date.now().toString(36)}`;
        let got;
        try { got = await release(project, name); }
        catch (e) { got = { result: 'error', detail: e.message, log: '' }; }
        finally { await call('POST', '/v1/remove', { name, images: true }).catch(() => {}); }
        const ok = got.result === project.expect && (!project.log || project.log.test(got.log));
        rows.push({ ok, title, expected: project.expect, ...got });
        console.log(`${ok ? 'ok  ' : 'FAIL'} ${title}: ${got.result} (${got.detail})`);
        if (!ok) {
            console.log(`     expected: ${project.expect}${project.log ? ` with ${project.log} in the log` : ''}`);
            if (got.dockerfile) console.log(`::group::Generated Dockerfile\n${got.dockerfile}\n::endgroup::`);
            if (got.log) console.log(`::group::Log\n${got.log.slice(-5000)}\n::endgroup::`);
        }
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
        const cell = (s) => String(s).replace(/[\\|]/g, '\\$&').replace(/\s+/g, ' ');
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['| | Repository | Expected | Result |', '|---|---|---|---|',
            ...rows.map((r) => `| ${r.ok ? '✅' : '❌'} | ${cell(r.title)} | ${r.expected} | ${r.result}: ${cell(r.detail)} |`), ''].join('\n'));
    }
    const failed = rows.filter((r) => !r.ok).length;
    console.log(`\n${rows.length - failed} of ${rows.length} as expected`);
    process.exit(failed ? 1 : 0);
})();
