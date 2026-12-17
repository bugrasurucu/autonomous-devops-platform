'use strict';
/**
 * End-to-end check of a RUNNING runner against real Docker and the real scanner image.
 *   docker build -t orbitron-scanner:latest scanner && docker build -t orbitron-runner runner
 *   docker run -d -p 127.0.0.1:4600:4600 -e RUNNER_TOKEN=$T -v /var/run/docker.sock:/var/run/docker.sock orbitron-runner
 *   RUNNER_TOKEN=$T node runner/e2e.js
 * Exits non-zero on the first failed expectation. Needs no cloud account and no LocalStack.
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
        assert.strictEqual((await call('POST', '/v1/start', { name: 'nginx', port: 4590, html: '' })).status, 400);
        assert.strictEqual((await call('POST', '/v1/start', { name: 'orbitron-live-ci', port: 22, html: '' })).status, 400);
        // 403 when provisioning is off on this runner, 400 (approval required) when it is on: never 200
        const p = await call('POST', '/v1/provision', { action: 'apply', deployId: 'X', files: [{ name: 'a.tf', content: 'x' }] });
        assert.ok(p.status === 403 || p.status === 400, `apply without approval returned ${p.status}`);
    });

    const name = `orbitron-live-ci${Date.now().toString(36)}`;
    await step('live container: start, serve, inspect, raise limits, remove', async () => {
        try {
            assert.strictEqual((await call('POST', '/v1/start', { name, port: 4590, html: '<h1>orbitron-ci</h1>' })).status, 200);
            // published ports can take a moment to accept connections right after `docker run`
            let page = '', lastErr;
            for (let i = 0; i < 15 && !page; i++) {
                try { page = await (await fetch('http://127.0.0.1:4590', { signal: AbortSignal.timeout(3000) })).text(); }
                catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 1000)); }
            }
            if (!page) throw new Error(`live container never answered on :4590 (${lastErr?.cause?.code ?? lastErr?.message})`);
            assert.ok(page.includes('orbitron-ci'), `unexpected page: ${page.slice(0, 80)}`);
            const info = await call('GET', `/v1/inspect?name=${name}`);
            assert.strictEqual(info.body.running, true);
            assert.strictEqual((await call('POST', '/v1/update', { name, memoryMb: 512, cpus: 1 })).status, 200);
            assert.strictEqual((await call('POST', '/v1/update', { name, memoryMb: 99999 })).status, 400);
            assert.strictEqual((await call('GET', `/v1/inspect?name=${name}`)).body.memBytes, 512 * 1048576);
        } finally {
            await call('POST', '/v1/remove', { name });
        }
        assert.strictEqual((await call('GET', `/v1/inspect?name=${name}`)).status, 404);
    });

    await step('no job containers are left behind', async () => {
        const left = execFileSync('docker', ['ps', '-a', '--filter', 'name=orbitron-job', '--format', '{{.Names}}']).toString().trim();
        assert.strictEqual(left, '', `leftover: ${left}`);
    });

    console.log(results.join('\n'));
})().catch((e) => { console.log(results.join('\n')); console.error('FAIL', e); process.exit(1); });
