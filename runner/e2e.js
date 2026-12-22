'use strict';
/**
 * End-to-end check of a RUNNING runner against real Docker and the real scanner image.
 *   docker build -t orbitron-scanner:latest scanner && docker build -t orbitron-runner runner
 *   docker run -d -p 127.0.0.1:4600:4600 -e RUNNER_TOKEN=$T -e MIRROR_PROVIDERS='hashicorp/random=~> 3.0' -e MIRROR_VOLUME=orbitron-tf-mirror-e2e -e MIRROR_AUTO=off \
 *     -e RUNNER_RELEASE=on -e PROBE_HOST=host.docker.internal --add-host host.docker.internal:host-gateway \
 *     -v /var/run/docker.sock:/var/run/docker.sock orbitron-runner
 *   RUNNER_TOKEN=$T MIRROR_VOLUME=orbitron-tf-mirror-e2e node runner/e2e.js
 * Exits non-zero on the first failed expectation. Needs no cloud account and no LocalStack; the release step downloads
 * this public repository from GitHub (E2E_REPO, E2E_REF).
 */
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');

const BASE = process.env.RUNNER_URL || 'http://127.0.0.1:4600';
const TOKEN = process.env.RUNNER_TOKEN;
if (!TOKEN) { console.error('RUNNER_TOKEN is required'); process.exit(2); }

const call = async (method, route, body, token = TOKEN) => {
    const res = await fetch(BASE + route, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(240000),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
};
const scan = (tool, files) => call('POST', '/v1/scan', { tool, files });
const results = [];
const step = async (name, fn) => {
    const t = Date.now();
    try { await fn(); results.push(`ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`); }
    catch (e) { results.push(`FAIL ${name}: ${e.message}`); console.log(results.join('\n')); process.exit(1); }
};

(async () => {
    await step('health is open, everything else needs the token', async () => {
        assert.strictEqual((await call('GET', '/healthz', undefined, null)).status, 200);
        assert.strictEqual((await call('POST', '/v1/scan', { tool: 'checkov', files: [] }, null)).status, 401);
        assert.strictEqual((await call('POST', '/v1/scan', { tool: 'checkov', files: [] }, 'wrong-token-0123456789')).status, 401);
    });

    await step('checkov job finds real misconfigurations', async () => {
        const r = await scan('checkov', [{ name: 'main.tf', content: 'resource "aws_s3_bucket" "b" {\n  bucket = "x"\n}\n' }]);
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.body.available, true, r.body.stderr);
        const report = JSON.parse(r.body.stdout);
        const failed = [].concat(report).reduce((n, x) => n + Number(x?.summary?.failed ?? 0), 0);
        assert.ok(failed > 0, `expected failed checks, got ${r.body.stdout.slice(0, 200)}`);
    });

    await step('hadolint job lints a Dockerfile', async () => {
        const r = await scan('hadolint', [{ name: 'Dockerfile', content: 'FROM node\nRUN apt-get update && apt-get install -y curl\n' }]);
        assert.strictEqual(r.body.available, true, r.body.stderr);
        assert.ok(JSON.parse(r.body.stdout).length > 0, 'expected findings');
    });

    await step('tofu validate job: valid config passes, broken config fails at init', async () => {
        const good = await scan('validate', [{ name: 'main.tf', content: 'variable "n" {\n  type = string\n}\noutput "o" {\n  value = var.n\n}\n' }]);
        assert.strictEqual(good.body.available, true, good.body.stderr);
        assert.strictEqual(JSON.parse(good.body.stdout).valid, true);
        const bad = await scan('validate', [{ name: 'main.tf', content: 'resource "x" {\n' }]);
        assert.strictEqual(bad.body.code, 10);
    });

    await step('job output never contains the runner token', async () => {
        const r = await scan('checkov', [{ name: 'main.tf', content: '# nothing\n' }]);
        assert.ok(!JSON.stringify(r.body).includes(TOKEN));
    });

    await step('invalid requests are rejected before any container starts', async () => {
        assert.strictEqual((await scan('sh', [{ name: 'a.tf', content: 'x' }])).status, 400);
        assert.strictEqual((await scan('checkov', [{ name: '../escape.tf', content: 'x' }])).status, 400);
        const rel = { name: 'orbitron-live-ci', host: 'github', repo: 'acme/app', ref: 'main', tag: 'v1', port: 4590, containerPort: 3000 };
        assert.strictEqual((await call('POST', '/v1/release', { ...rel, name: 'nginx' })).status, 400);
        assert.strictEqual((await call('POST', '/v1/release', { ...rel, port: 22 })).status, 400);
        assert.strictEqual((await call('POST', '/v1/release', { ...rel, host: 'evil.example' })).status, 400);
        assert.strictEqual((await call('POST', '/v1/release', { ...rel, repo: '../../etc' })).status, 400);
        assert.strictEqual((await call('POST', '/v1/run', { name: 'orbitron-live-ci', image: 'nginx:latest', port: 4590, containerPort: 80 })).status, 400);
        assert.strictEqual((await call('POST', '/v1/run', { name: 'orbitron-live-ci', image: 'orbitron-app-other:v1', port: 4590, containerPort: 80 })).status, 400);
        assert.strictEqual((await call('GET', '/v1/probe?port=22')).status, 400);
        // 403 when provisioning is off on this runner, 400 (approval required) when it is on: never 200
        const p = await call('POST', '/v1/provision', { action: 'apply', deployId: 'X', files: [{ name: 'a.tf', content: 'x' }] });
        assert.ok(p.status === 403 || p.status === 400, `apply without approval returned ${p.status}`);
    });

    // The runner under test must be started with MIRROR_PROVIDERS="hashicorp/random=~> 3.0" and MIRROR_VOLUME=<MIRROR_VOLUME>.
    const MIRROR_VOLUME = process.env.MIRROR_VOLUME || 'orbitron-tf-mirror';
    await step('provider mirror: refresh from the runner list, then init a provider OFFLINE from it', async () => {
        try {
            const r = await call('POST', '/v1/mirror/refresh', { providers: 'evil/backdoor=1.0' });
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.body.code, 0, r.body.stderr);
            assert.ok(r.body.stdout.includes('hashicorp/random'), r.body.stdout);
            assert.ok(!r.body.stdout.includes('evil'), 'caller-supplied providers must be ignored');
            // same flags a runner job uses: no network at all, mirror mounted read-only
            const out = execFileSync('docker', ['run', '--rm', '--pull', 'never', '--network', 'none', '--read-only',
                '--tmpfs', '/w:rw,exec,size=512m,uid=10001,gid=10001', '--tmpfs', '/tmp:rw,size=256m,uid=10001,gid=10001',
                '--cap-drop', 'ALL', '--user', '10001:10001', '-v', `${MIRROR_VOLUME}:/mirror:ro`, '-e', 'TF_CLI_CONFIG_FILE=/mirror/tofurc',
                '--entrypoint', 'sh', 'orbitron-scanner:latest', '-c',
                'cd /w && printf \'terraform {\\n  required_providers {\\n    r = { source = "hashicorp/random", version = "~> 3.0" }\\n  }\\n}\\n\' > main.tf && tofu init -input=false -no-color 2>&1'],
                { timeout: 120000 }).toString();
            assert.ok(/Installed hashicorp\/random/.test(out), out.slice(-300));
            // a job that tries to WRITE to the mirror is refused (read-only mount)
            let wrote = true;
            try { execFileSync('docker', ['run', '--rm', '--pull', 'never', '--network', 'none', '--user', '10001:10001', '-v', `${MIRROR_VOLUME}:/mirror:ro`, '--entrypoint', 'sh', 'orbitron-scanner:latest', '-c', 'touch /mirror/pwned'], { stdio: 'pipe' }); }
            catch { wrote = false; }
            assert.strictEqual(wrote, false, 'the mirror must be read-only for jobs');
        } finally {
            try { execFileSync('docker', ['volume', 'rm', '-f', MIRROR_VOLUME], { stdio: 'ignore' }); } catch { /* best effort */ }
        }
    });

    // A release downloads a real repository from GitHub (this one, E2E_REPO@E2E_REF), builds it with the supplied
    // Dockerfile (the repository root has none), runs it, and the runner probes it over HTTP.
    const id = `ci${Date.now().toString(36)}`;
    const name = `orbitron-live-${id}`;
    const PORT = 4590;
    const app = (body, status) =>
        ['FROM node:24-alpine', 'WORKDIR /app',
            `RUN printf '%s' "require('http').createServer((q,s)=>{s.statusCode=${status};s.end('${body}')}).listen(process.env.PORT)" > server.js`,
            'USER node', 'CMD ["node", "server.js"]'].join('\n');
    const release = (tag, dockerfile) => call('POST', '/v1/release', {
        name, host: 'github', repo: process.env.E2E_REPO || 'bugrasurucu/autonomous-devops-platform', ref: process.env.E2E_REF || 'main',
        tag, port: PORT, containerPort: 3000, dockerfile, token: process.env.E2E_GITHUB_TOKEN || undefined,
    });
    const probeUntil = async (want) => {
        let last;
        for (let i = 0; i < 20; i++) {
            last = (await call('GET', `/v1/probe?port=${PORT}`)).body;
            if (want(last)) return last;
            await new Promise((r) => setTimeout(r, 1000));
        }
        throw new Error(`probe never matched: ${JSON.stringify(last)}`);
    };
    await step('release: download, build, run, probe; a bad release, then roll back; remove with images', async () => {
        try {
            const v1 = await release('v1', app('orbitron-e2e v1', 200));
            assert.strictEqual(v1.status, 200, JSON.stringify(v1.body).slice(0, 300));
            assert.strictEqual(v1.body.ok, true, v1.body.log);
            assert.strictEqual(v1.body.dockerfile, 'generated');
            assert.strictEqual(v1.body.image, `orbitron-app-${id}:v1`);
            // Trivy scanned the built image offline and returned a real report (node:24-alpine has an OS to scan)
            assert.strictEqual(v1.body.imageScan.available, true, JSON.stringify(v1.body.imageScan));
            assert.strictEqual(v1.body.imageScan.code, 0, v1.body.imageScan.stderr);
            const scan = JSON.parse(v1.body.imageScan.stdout);
            assert.ok(scan.counts && typeof scan.total === 'number' && scan.dbUpdatedAt, v1.body.imageScan.stdout.slice(0, 300));
            assert.match(String(scan.os), /alpine/);
            assert.strictEqual((await probeUntil((p) => p.status === 200)).reachable, true);

            const info = await call('GET', `/v1/inspect?name=${name}`);
            assert.strictEqual(info.body.running, true);
            assert.strictEqual(info.body.image, `orbitron-app-${id}:v1`);
            assert.strictEqual((await call('POST', '/v1/update', { name, memoryMb: 768, cpus: 1 })).status, 200);
            assert.strictEqual((await call('POST', '/v1/update', { name, memoryMb: 99999 })).status, 400);
            assert.strictEqual((await call('GET', `/v1/inspect?name=${name}`)).body.memBytes, 768 * 1048576);

            const v2 = await release('v2', app('broken', 500));
            assert.strictEqual(v2.body.ok, true);
            await probeUntil((p) => p.status === 500);

            assert.strictEqual((await call('POST', '/v1/run', { name, image: `orbitron-app-${id}:v1`, port: PORT, containerPort: 3000 })).status, 200);
            await probeUntil((p) => p.status === 200);

            const failed = await release('v3', 'FROM node:24-alpine\nRUN exit 3\n');
            assert.strictEqual(failed.body.ok, false);
            assert.strictEqual(failed.body.stage, 'build');
            assert.ok(failed.body.log.length > 0, 'a failed build returns its log');
            await probeUntil((p) => p.status === 200); // the running release is untouched by a failed build
        } finally {
            await call('POST', '/v1/remove', { name, images: true });
        }
        assert.strictEqual((await call('GET', `/v1/inspect?name=${name}`)).status, 404);
        const images = execFileSync('docker', ['images', '-q', `orbitron-app-${id}`]).toString().trim();
        assert.strictEqual(images, '', 'remove with images:true deletes every image of the deployment');
    });

    await step('no job containers are left behind', async () => {
        const left = execFileSync('docker', ['ps', '-a', '--filter', 'name=orbitron-job', '--format', '{{.Names}}']).toString().trim();
        assert.strictEqual(left, '', `leftover: ${left}`);
    });

    console.log(results.join('\n'));
})().catch((e) => { console.log(results.join('\n')); console.error('FAIL', e); process.exit(1); });
