import * as http from 'http';
import { nodeHttpFetch, LocalDockerRuntime, RemoteRunnerRuntime, createContainerRuntime, ExecFn, MAX_CPUS, MAX_MEMORY_MB } from './container-runtime';

const NAME = 'orbitron-live-dep1';

describe('LocalDockerRuntime', () => {
    const recorder = (stdout = '') => {
        const calls: string[][] = [];
        const exec: ExecFn = async (_f, args) => { calls.push(args); return { stdout, stderr: '' }; };
        return { exec, calls };
    };

    it('starts a fixed image on the requested port with argv only', async () => {
        const { exec, calls } = recorder();
        await new LocalDockerRuntime(exec).start({ name: NAME, port: 4510, html: '<h1>x</h1>' });
        expect(calls.map((c) => c[0])).toEqual(['rm', 'run', 'cp']);
        expect(calls[1]).toEqual(['run', '-d', '--name', NAME, '-p', '4510:80', 'nginx:alpine']);
    });

    it('rejects bad names, ports and limits before running anything', async () => {
        const { exec, calls } = recorder();
        const rt = new LocalDockerRuntime(exec);
        await expect(rt.start({ name: 'evil; rm -rf /', port: 4510, html: '' })).rejects.toThrow('Invalid container name');
        await expect(rt.start({ name: NAME, port: 80, html: '' })).rejects.toThrow('Port');
        await expect(rt.update(NAME, { memoryMb: MAX_MEMORY_MB + 1 })).rejects.toThrow('memoryMb');
        await expect(rt.update(NAME, { cpus: MAX_CPUS + 1 })).rejects.toThrow('cpus');
        await expect(rt.remove('other-container')).rejects.toThrow('Invalid container name');
        expect(calls).toEqual([]);
    });

    it('parses inspect output and returns null when the container is missing', async () => {
        const ok = recorder('abc123|true|2026-01-01T00:00:00Z|running|268435456|500000000\n');
        expect(await new LocalDockerRuntime(ok.exec).inspect(NAME)).toEqual({
            id: 'abc123', running: true, startedAt: '2026-01-01T00:00:00Z', status: 'running', memBytes: 268435456, nanoCpus: 500000000,
        });
        const missing: ExecFn = async () => { throw new Error('No such object'); };
        expect(await new LocalDockerRuntime(missing).inspect(NAME)).toBeNull();
    });
});

describe('RemoteRunnerRuntime', () => {
    const fake = (responder: (url: string, init: any) => { status: number; body: any }) => {
        const requests: Array<{ url: string; init: any }> = [];
        const fetchFn = async (url: string, init: any) => {
            requests.push({ url, init });
            const r = responder(url, init);
            return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
        };
        return { fetchFn, requests };
    };

    it('requires a token and sends it as a bearer header', async () => {
        expect(() => new RemoteRunnerRuntime('http://runner:4600', '')).toThrow('RUNNER_TOKEN');
        const { fetchFn, requests } = fake(() => ({ status: 200, body: {} }));
        await new RemoteRunnerRuntime('http://runner:4600/', 'secret-token-123456', fetchFn as any).restart(NAME);
        expect(requests[0].url).toBe('http://runner:4600/v1/restart');
        expect(requests[0].init.headers.authorization).toBe('Bearer secret-token-123456');
        expect(JSON.parse(requests[0].init.body)).toEqual({ name: NAME });
    });

    it('maps 404 to null on inspect and surfaces runner errors on mutations', async () => {
        const rt404 = new RemoteRunnerRuntime('http://r', 'tok-tok-tok-tok-1', fake(() => ({ status: 404, body: { error: 'not found' } })).fetchFn as any);
        expect(await rt404.inspect(NAME)).toBeNull();
        expect(await rt404.logs(NAME)).toEqual([]);
        const rt500 = new RemoteRunnerRuntime('http://r', 'tok-tok-tok-tok-1', fake(() => ({ status: 500, body: { error: 'docker exploded' } })).fetchFn as any);
        await expect(rt500.restart(NAME)).rejects.toThrow('docker exploded');
    });

    it('validates locally so the runner is never sent an invalid request', async () => {
        const { fetchFn, requests } = fake(() => ({ status: 200, body: {} }));
        const rt = new RemoteRunnerRuntime('http://r', 'tok-tok-tok-tok-1', fetchFn as any);
        await expect(rt.update(NAME, { cpus: 99 })).rejects.toThrow('cpus');
        await expect(rt.restart('../../etc')).rejects.toThrow('Invalid container name');
        expect(requests).toEqual([]);
    });
});

describe('createContainerRuntime', () => {
    it('uses the runner when RUNNER_URL is set, the local docker CLI otherwise', () => {
        expect(createContainerRuntime({ RUNNER_URL: 'http://runner:4600', RUNNER_TOKEN: 'abcdefabcdefabcdef' } as any).kind).toBe('remote-runner');
        expect(createContainerRuntime({} as any).kind).toBe('local-docker');
        expect(() => createContainerRuntime({ RUNNER_URL: 'http://runner:4600' } as any)).toThrow('RUNNER_TOKEN');
    });
});

describe('nodeHttpFetch', () => {
    const serve = (handler: http.RequestListener) => new Promise<{ url: string; close: () => void }>((resolve) => {
        const server = http.createServer(handler);
        server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as any).port}`, close: () => { server.closeAllConnections(); server.close(); } }));
    });

    it('sends method, headers and body, and parses JSON responses incl. non-2xx', async () => {
        const seen: any[] = [];
        const s = await serve((req, res) => {
            let body = ''; req.on('data', (c) => (body += c));
            req.on('end', () => { seen.push({ m: req.method, a: req.headers.authorization, body }); res.writeHead(req.url === '/bad' ? 400 : 200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: req.url !== '/bad' })); });
        });
        const ok = await nodeHttpFetch(`${s.url}/x`, { method: 'POST', headers: { authorization: 'Bearer t' }, body: '{"a":1}' });
        expect(ok.status).toBe(200);
        expect(await ok.json()).toEqual({ ok: true });
        expect(seen[0]).toEqual({ m: 'POST', a: 'Bearer t', body: '{"a":1}' });
        const bad = await nodeHttpFetch(`${s.url}/bad`, { method: 'GET', headers: {} });
        expect(bad.ok).toBe(false);
        expect(bad.status).toBe(400);
        s.close();
    });

    it('honours the abort signal (the caller sets the time limit, not the HTTP client)', async () => {
        const s = await serve(() => { /* never answers */ });
        const ctrl = new AbortController();
        const p = nodeHttpFetch(`${s.url}/slow`, { method: 'GET', headers: {}, signal: ctrl.signal });
        setTimeout(() => ctrl.abort(), 100);
        await expect(p).rejects.toMatchObject({ name: 'AbortError' });
        s.close();
    });
});
