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
function setup(opts = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-docker-'));
    const log = path.join(dir, 'calls.log');
    const bin = path.join(dir, 'docker');
    fs.writeFileSync(bin, `#!/bin/sh
echo "$@" >> "${log}"
case "$1" in
  run) case " $* " in *" -i "*) cat > "${dir}/last.tar"; [ "$FAKE_SLOW" = 1 ] && sleep 5 ;; esac ;;
  volume) [ "$2" = inspect ] && [ "$FAKE_NOVOL" = 1 ] && exit 1 ;;
  inspect) [ "$FAKE_MISSING" = 1 ] && { echo "Error: No such object" >&2; exit 1; }; echo "abc123def456|true|2026-01-01T00:00:00Z|running|268435456|500000000" ;;
  logs) echo "line one"; echo "line two" >&2 ;;
esac
exit 0
`, { mode: 0o755 });
    const server = createRunner({ token: TOKEN, dockerBin: bin, ...opts });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
        const base = `http://127.0.0.1:${server.address().port}`;
        const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []);
        const call = (method, route, body, token = TOKEN) => fetch(base + route, {
            method,
            headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
            body: body === undefined ? undefined : JSON.stringify(body),
        }).then(async (r) => ({ status: r.status, body: await r.json() }));
        const stdinFile = (n) => require('child_process').execFileSync('tar', ['-xOf', path.join(dir, 'last.tar'), `./${n}`]).toString();
        resolve({ server, call, calls, stdinFile, close: () => { server.closeAllConnections(); server.close(); } });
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
    for (const flag of ['--rm', '--pull never', '--network none', '--read-only', '--cap-drop ALL', 'no-new-privileges', '--pids-limit 256', '--memory 1g', '--user 10001:10001', 'size=512m']) {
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
    assert.ok(runs[0].includes('size=1536m') && runs[0].includes('--memory 3g')); // room for provider binaries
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

const PROV = { provision: true, provisionEndpoint: 'http://localstack:4566', provisionNetwork: 'orb-net' };
const TF = [{ name: 'main.tf', content: 'resource "aws_s3_bucket" "b" {}' }];

test('provisioning is disabled unless the runner itself enables it', async () => {
    const t = await setup();
    const r = await t.call('POST', '/v1/provision', { action: 'plan', deployId: 'DEP-1', files: TF });
    assert.strictEqual(r.status, 403);
    assert.deepStrictEqual(t.calls(), []);
    t.close();
});

test('plan runs in a locked-down job with a tmpfs state (no state yet), fixed network, dummy credentials and a runner-generated override', async () => {
    process.env.FAKE_NOVOL = '1';
    const t = await setup(PROV);
    const r = await t.call('POST', '/v1/provision', { action: 'plan', deployId: 'DEP-1', files: TF, region: 'eu-west-1', image: 'evil', network: 'host', endpoint: 'http://169.254.169.254', env: { X: 'y' } });
    assert.strictEqual(r.status, 200);
    const run = t.calls().find((c) => c.startsWith('run '));
    for (const f of ['--network orb-net', '--read-only', '--cap-drop ALL', 'no-new-privileges', '--user 10001:10001', '--pull never', '--tmpfs /state:', '-e AWS_ACCESS_KEY_ID=test', '-e AWS_DEFAULT_REGION=eu-west-1', '--entrypoint /usr/local/bin/provision']) {
        assert.ok(run.includes(f), `missing ${f} in ${run}`);
    }
    assert.ok(run.endsWith('orbitron-scanner:latest plan'));
    assert.ok(!run.includes('evil') && !run.includes('host ') && !run.includes('169.254') && !run.includes('-v '));
    delete process.env.FAKE_NOVOL;
    const override = t.stdinFile('orbitron_override.tf');
    assert.ok(override.includes('http://localstack:4566') && override.includes('eu-west-1') && !override.includes('169.254'));
    assert.ok(t.stdinFile('main.tf').includes('aws_s3_bucket'));
    t.close();
});

test('apply uses the per-deployment state volume; a caller-supplied override file is replaced', async () => {
    const t = await setup(PROV);
    const files = [...TF, { name: 'orbitron_override.tf', content: 'provider "aws" { endpoints { s3 = "https://real.aws" } }' }];
    const r = await t.call('POST', '/v1/provision', { action: 'apply', deployId: 'DEP-1', files, approved: true });
    assert.strictEqual(r.status, 200);
    const run = t.calls().find((c) => c.startsWith('run '));
    assert.ok(run.includes('-v orbitron-prov-DEP-1:/state') && run.endsWith(' apply'));
    assert.ok(!t.stdinFile('orbitron_override.tf').includes('real.aws'));
    t.close();
});

test('apply and destroy require approved=true on the runner too', async () => {
    const t = await setup(PROV);
    for (const action of ['apply', 'destroy']) {
        for (const approved of [undefined, false, 'true', 1]) {
            const r = await t.call('POST', '/v1/provision', { action, deployId: 'DEP-1', files: TF, approved });
            assert.strictEqual(r.status, 400, `${action} approved=${approved}`);
        }
    }
    assert.deepStrictEqual(t.calls(), []);
    t.close();
});

test('provision rejects bad ids, regions, actions and non-.tf files without running docker', async () => {
    const t = await setup(PROV);
    const bad = [
        { action: 'plan', deployId: '../x', files: TF },
        { action: 'plan', deployId: 'a b', files: TF },
        { action: 'plan', deployId: 'DEP-1', files: TF, region: 'us-east-1; rm -rf /' },
        { action: 'shell', deployId: 'DEP-1', files: TF },
        { action: 'plan', deployId: 'DEP-1', files: [{ name: 'run.sh', content: 'x' }] },
        { action: 'plan', deployId: 'DEP-1', files: [{ name: '../a.tf', content: 'x' }] },
        { action: 'plan', deployId: 'DEP-1', files: [] },
    ];
    for (const b of bad) assert.strictEqual((await t.call('POST', '/v1/provision', b)).status, 400, JSON.stringify(b).slice(0, 70));
    assert.deepStrictEqual(t.calls(), []);
    t.close();
});

test('destroy with no state volume reports it without starting a job; with one it destroys then removes the volume', async () => {
    process.env.FAKE_NOVOL = '1';
    let t = await setup(PROV);
    const none = await t.call('POST', '/v1/provision', { action: 'destroy', deployId: 'DEP-1', approved: true });
    assert.strictEqual(none.body.code, 20);
    assert.ok(!t.calls().some((c) => c.startsWith('run ')));
    t.close();
    delete process.env.FAKE_NOVOL;

    t = await setup(PROV);
    const ok = await t.call('POST', '/v1/provision', { action: 'destroy', deployId: 'DEP-1', approved: true });
    assert.strictEqual(ok.body.code, 0);
    const c = t.calls();
    assert.ok(c.some((x) => x.startsWith('run ') && x.includes('-v orbitron-prov-DEP-1:/state') && x.endsWith(' destroy')));
    assert.ok(c.includes('volume rm -f orbitron-prov-DEP-1'));
    t.close();
});

test('the emulator endpoint must be a local emulator host', async () => {
    const t = await setup({ ...PROV, provisionEndpoint: 'https://s3.amazonaws.com' });
    assert.strictEqual((await t.call('POST', '/v1/provision', { action: 'plan', deployId: 'DEP-1', files: TF })).status, 400);
    assert.deepStrictEqual(t.calls(), []);
    t.close();
});

test('a job is killed and its lock released when the caller disconnects', async () => {
    process.env.FAKE_SLOW = '1';
    const t = await setup(PROV);
    const base = `http://127.0.0.1:${t.server.address().port}`;
    const ctrl = new AbortController();
    const slow = fetch(base + '/v1/provision', {
        method: 'POST', signal: ctrl.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ action: 'plan', deployId: 'DEP-9', files: TF }),
    }).catch(() => 'aborted');
    await new Promise((r) => setTimeout(r, 600));
    ctrl.abort();
    assert.strictEqual(await slow, 'aborted');
    await new Promise((r) => setTimeout(r, 600));
    assert.ok(t.calls().some((c) => /^rm -f orbitron-job-[0-9a-f]{16}$/.test(c)), 'job container was not removed');
    delete process.env.FAKE_SLOW;
    // the lock is gone, so the same deployment can start a new job
    const again = await t.call('POST', '/v1/provision', { action: 'plan', deployId: 'DEP-9', files: TF });
    assert.strictEqual(again.status, 200);
    t.close();
});

test('plan mounts an existing state volume read-only so it reports what apply already created', async () => {
    const t = await setup(PROV);
    await t.call('POST', '/v1/provision', { action: 'plan', deployId: 'DEP-1', files: TF });
    const run = t.calls().find((c) => c.startsWith('run '));
    assert.ok(run.includes('-v orbitron-prov-DEP-1:/state:ro') && !run.includes('--tmpfs /state'), run);
    t.close();
});

test('validate jobs mount the provider mirror read-only when it exists; checkov/hadolint never do', async () => {
    let t = await setup();
    await t.call('POST', '/v1/scan', { tool: 'validate', files: [{ name: 'main.tf', content: 'x' }] });
    await t.call('POST', '/v1/scan', { tool: 'checkov', files: [{ name: 'main.tf', content: 'x' }] });
    await t.call('POST', '/v1/scan', { tool: 'hadolint', files: [{ name: 'Dockerfile', content: 'FROM x' }] });
    const runs = t.calls().filter((c) => c.startsWith('run '));
    assert.ok(runs[0].includes('-v orbitron-tf-mirror:/mirror:ro'));
    assert.ok(!runs[1].includes('/mirror') && !runs[2].includes('/mirror'));
    t.close();

    process.env.FAKE_NOVOL = '1';
    t = await setup();
    await t.call('POST', '/v1/scan', { tool: 'validate', files: [{ name: 'main.tf', content: 'x' }] });
    delete process.env.FAKE_NOVOL;
    assert.ok(!t.calls().find((c) => c.startsWith('run ')).includes('/mirror'), 'no mirror volume yet => no mount');
    t.close();
});

test('provisioning jobs mount the mirror read-only too; RUNNER_MIRROR=off disables the mount', async () => {
    let t = await setup(PROV);
    await t.call('POST', '/v1/provision', { action: 'plan', deployId: 'DEP-1', files: TF });
    assert.ok(t.calls().find((c) => c.startsWith('run ')).includes('-v orbitron-tf-mirror:/mirror:ro'));
    t.close();
    t = await setup({ ...PROV, mirrorEnabled: false });
    await t.call('POST', '/v1/provision', { action: 'plan', deployId: 'DEP-1', files: TF });
    assert.ok(!t.calls().find((c) => c.startsWith('run ')).includes('/mirror'));
    t.close();
});

test('mirror refresh: needs the token, uses ONLY the runner-configured provider list, and is the only read-write mount', async () => {
    const t = await setup({ mirrorProviders: 'hashicorp/aws=~> 5.0;hashicorp/random=~> 3.0' });
    assert.strictEqual((await t.call('POST', '/v1/mirror/refresh', {}, null)).status, 401);
    assert.deepStrictEqual(t.calls(), []);
    const r = await t.call('POST', '/v1/mirror/refresh', { providers: 'evil/backdoor=1.0', image: 'evil' });
    assert.strictEqual(r.status, 200);
    const run = t.calls().find((c) => c.startsWith('run '));
    assert.ok(run.includes('-v orbitron-tf-mirror:/mirror ') && !run.includes('/mirror:ro'), run);
    assert.ok(run.includes('-e MIRROR_PROVIDERS=hashicorp/aws=~> 5.0;hashicorp/random=~> 3.0'));
    assert.ok(run.includes('--entrypoint /usr/local/bin/mirror') && !run.includes('evil') && run.includes('--cap-drop ALL') && run.includes('--read-only'));
    t.close();
});

test('mirror refresh is refused when the mirror is disabled; a malformed provider list stops the runner from starting', async () => {
    const t = await setup({ mirrorEnabled: false });
    assert.strictEqual((await t.call('POST', '/v1/mirror/refresh', {})).status, 403);
    assert.deepStrictEqual(t.calls(), []);
    t.close();
    for (const bad of ['', 'hashicorp/aws', 'aws=~> 5.0', 'hashicorp/aws=~> 5.0; evil/$(id)=1', '../x/y=1']) {
        assert.throws(() => createRunner({ token: TOKEN, mirrorProviders: bad }), /MIRROR_PROVIDERS/, bad);
    }
});

test('ensureMirror fills a missing mirror once and leaves an existing one alone', async () => {
    process.env.FAKE_NOVOL = '1';
    let t = await setup();
    const filled = await t.server.ensureMirror();
    assert.strictEqual(filled.refreshed, true);
    assert.ok(t.calls().some((c) => c.startsWith('run ') && c.includes('/usr/local/bin/mirror')));
    t.close();
    delete process.env.FAKE_NOVOL;

    t = await setup();
    const kept = await t.server.ensureMirror();
    assert.deepStrictEqual([kept.refreshed, kept.reason], [false, 'exists']);
    assert.ok(!t.calls().some((c) => c.startsWith('run ')));
    t.close();

    t = await setup({ mirrorEnabled: false });
    assert.strictEqual((await t.server.ensureMirror()).reason, 'disabled');
    t.close();
});
