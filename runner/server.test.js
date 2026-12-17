'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRunner } = require('./server');

const TOKEN = 'test-token-0123456789';
const NAME = 'orbitron-live-dep1';

// A fake `docker` that records its argv and answers inspect/logs like the real CLI.
function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-docker-'));
    const log = path.join(dir, 'calls.log');
    const bin = path.join(dir, 'docker');
    fs.writeFileSync(bin, `#!/bin/sh
echo "$@" >> "${log}"
case "$1" in
  inspect) [ "$FAKE_MISSING" = 1 ] && { echo "Error: No such object" >&2; exit 1; }; echo "abc123def456|true|2026-01-01T00:00:00Z|running|268435456|500000000" ;;
  logs) echo "line one"; echo "line two" >&2 ;;
esac
exit 0
`, { mode: 0o755 });
    const server = createRunner({ token: TOKEN, dockerBin: bin });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
        const base = `http://127.0.0.1:${server.address().port}`;
        const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []);
        const call = (method, route, body, token = TOKEN) => fetch(base + route, {
            method,
            headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
            body: body === undefined ? undefined : JSON.stringify(body),
        }).then(async (r) => ({ status: r.status, body: await r.json() }));
        resolve({ server, call, calls, close: () => { server.closeAllConnections(); server.close(); } });
    }));
}

test('refuses to be created without a strong token', () => {
    assert.throws(() => createRunner({ token: '' }), /RUNNER_TOKEN/);
    assert.throws(() => createRunner({ token: 'short' }), /RUNNER_TOKEN/);
});

test('healthz is open; everything else needs the bearer token', async () => {
    const t = await setup();
    assert.strictEqual((await t.call('GET', '/healthz', undefined, null)).status, 200);
    assert.strictEqual((await t.call('POST', '/v1/restart', { name: NAME }, null)).status, 401);
    assert.strictEqual((await t.call('POST', '/v1/restart', { name: NAME }, 'wrong-token-0123456789')).status, 401);
    assert.strictEqual((await t.call('GET', `/v1/inspect?name=${NAME}`, undefined, 'x')).status, 401);
    assert.deepStrictEqual(t.calls(), []); // nothing reached docker
    t.close();
});

test('start uses only the fixed image and the validated name/port', async () => {
    const t = await setup();
    const r = await t.call('POST', '/v1/start', { name: NAME, port: 4510, html: '<h1>x</h1>' });
    assert.strictEqual(r.status, 200);
    const c = t.calls();
    assert.strictEqual(c[1], `run -d --name ${NAME} -p 4510:80 nginx:alpine`);
    assert.ok(c[2].startsWith('cp ') && c[2].endsWith(`${NAME}:/usr/share/nginx/html/index.html`));
    t.close();
});

test('rejects anything outside the allow-list without invoking docker', async () => {
    const t = await setup();
    const bad = [
        ['POST', '/v1/start', { name: 'evil', port: 4510, html: '' }],
        ['POST', '/v1/start', { name: NAME, port: 80, html: '' }],
        ['POST', '/v1/start', { name: NAME, port: 4510, html: 'x'.repeat(520 * 1024) }],
        ['POST', '/v1/remove', { name: '../../etc' }],
        ['POST', '/v1/restart', { name: 'orbitron-live-X; rm -rf /' }],
        ['POST', '/v1/update', { name: NAME, memoryMb: 4096 }],
        ['POST', '/v1/update', { name: NAME, memoryMb: 10 }],
        ['POST', '/v1/update', { name: NAME, cpus: 64 }],
        ['POST', '/v1/update', { name: NAME }],
        ['GET', '/v1/inspect?name=nginx', undefined],
        ['GET', '/v1/logs?name=--all', undefined],
    ];
    for (const [m, route, body] of bad) {
        const r = await t.call(m, route, body);
        assert.strictEqual(r.status, 400, `${m} ${route} ${JSON.stringify(body ?? "").slice(0, 60)} -> ${r.status}`);
    }
    assert.deepStrictEqual(t.calls(), []);
    t.close();
});

test('extra caller fields (image, privileged, mounts) never reach docker', async () => {
    const t = await setup();
    await t.call('POST', '/v1/start', { name: NAME, port: 4511, html: 'x', image: 'evil/img', privileged: true, mounts: ['/:/host'] });
    const joined = t.calls().join('\n');
    assert.ok(!joined.includes('evil/img') && !joined.includes('privileged') && !joined.includes('/host'));
    t.close();
});

test('update builds memory/cpu flags within the ceilings', async () => {
    const t = await setup();
    assert.strictEqual((await t.call('POST', '/v1/update', { name: NAME, memoryMb: 1024, cpus: 2 })).status, 200);
    assert.deepStrictEqual(t.calls(), [`update --memory=1024m --memory-swap=1024m --cpus=2 ${NAME}`]);
    t.close();
});

test('inspect and logs return parsed data', async () => {
    const t = await setup();
    const i = await t.call('GET', `/v1/inspect?name=${NAME}`);
    assert.deepStrictEqual(i.body, { id: 'abc123def456', running: true, startedAt: '2026-01-01T00:00:00Z', status: 'running', memBytes: 268435456, nanoCpus: 500000000 });
    const l = await t.call('GET', `/v1/logs?name=${NAME}&tail=999`);
    assert.deepStrictEqual(l.body.logs, ['line one', 'line two']);
    assert.ok(t.calls().includes(`logs --tail 200 ${NAME}`)); // tail is clamped
    t.close();
});

test('a missing container is a 404', async () => {
    process.env.FAKE_MISSING = '1';
    const t = await setup();
    assert.strictEqual((await t.call('GET', `/v1/inspect?name=${NAME}`)).status, 404);
    delete process.env.FAKE_MISSING;
    t.close();
});

test('scan runs one allow-listed tool in a locked-down job and returns its output', async () => {
    const t = await setup();
    const r = await t.call('POST', '/v1/scan', { tool: 'checkov', files: [{ name: 'terraform/main.tf', content: 'x' }], image: 'evil/img', network: 'host' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.available, true);
    const run = t.calls().find((c) => c.startsWith('run '));
    for (const flag of ['--rm', '--pull never', '--network none', '--read-only', '--cap-drop ALL', 'no-new-privileges', '--pids-limit 256', '--memory 1g', '--user 10001:10001']) {
        assert.ok(run.includes(flag), `missing ${flag} in: ${run}`);
    }
    assert.ok(run.endsWith('orbitron-scanner:latest checkov'));
    assert.ok(!run.includes('evil/img') && !run.includes('host') && !run.includes('-e ') && !run.includes('-v '));
    t.close();
});

test('only validate gets network access (provider download); the others run with none', async () => {
    const t = await setup();
    await t.call('POST', '/v1/scan', { tool: 'validate', files: [{ name: 'main.tf', content: 'x' }] });
    await t.call('POST', '/v1/scan', { tool: 'hadolint', files: [{ name: 'Dockerfile', content: 'FROM x' }] });
    const runs = t.calls().filter((c) => c.startsWith('run '));
    assert.ok(runs[0].includes('--network bridge') && runs[0].endsWith(' validate'));
    assert.ok(runs[1].includes('--network none') && runs[1].endsWith(' hadolint'));
    t.close();
});

test('scan rejects unknown tools, traversal paths and oversized or excessive artifacts without running docker', async () => {
    const t = await setup();
    const ok = [{ name: 'main.tf', content: 'x' }];
    const bad = [
        { tool: 'sh', files: ok },
        { tool: 'checkov', files: [] },
        { tool: 'checkov', files: [{ name: '../etc/passwd', content: 'x' }] },
        { tool: 'checkov', files: [{ name: '/abs/path', content: 'x' }] },
        { tool: 'checkov', files: [{ name: 'a.tf', content: 'x'.repeat(300 * 1024) }] },
        { tool: 'checkov', files: Array.from({ length: 51 }, (_, i) => ({ name: `f${i}.tf`, content: 'x' })) },
        { tool: 'checkov', files: [{ name: 'a.tf', content: 5 }] },
    ];
    for (const b of bad) assert.strictEqual((await t.call('POST', '/v1/scan', b)).status, 400, JSON.stringify(b).slice(0, 80));
    assert.deepStrictEqual(t.calls(), []);
    t.close();
});
