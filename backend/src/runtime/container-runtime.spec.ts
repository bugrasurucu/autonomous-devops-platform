import * as http from 'http';
import { createContainerRuntime, NoRuntime, NO_RUNNER, nodeHttpFetch, RemoteRunnerRuntime } from './container-runtime';

type Call = { url: string; method: string; headers: Record<string, string>; body?: any };

function fakeFetch(reply: (c: Call) => { status?: number; body: unknown }) {
    const calls: Call[] = [];
    const fn = async (url: string, init: any) => {
        const c: Call = { url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined };
        calls.push(c);
        const r = reply(c);
        const status = r.status ?? 200;
        return { ok: status >= 200 && status < 300, status, json: async () => r.body };
    };
    return { fn, calls };
}

describe('createContainerRuntime', () => {
    it('uses the runner when RUNNER_URL is set and refuses to run without its token', () => {
        expect(createContainerRuntime({ RUNNER_URL: 'http://runner:4600', RUNNER_TOKEN: 'x'.repeat(20) }).kind).toBe('runner');
        expect(() => createContainerRuntime({ RUNNER_URL: 'http://runner:4600' })).toThrow(/RUNNER_TOKEN/);
    });

    it('without a runner, reads are empty and actions explain what is missing', async () => {
        const rt = createContainerRuntime({});
        expect(rt).toBeInstanceOf(NoRuntime);
        expect(await rt.inspect('orbitron-live-a')).toBeNull();
        expect(await rt.logs('orbitron-live-a')).toEqual([]);
        await expect(rt.restart('orbitron-live-a')).rejects.toThrow(NO_RUNNER);
        await expect(rt.release({} as any)).rejects.toThrow(/RUNNER_URL/);
    });
});

describe('RemoteRunnerRuntime', () => {
    const rel = { name: 'orbitron-live-dep1', host: 'github' as const, repo: 'acme/api', ref: 'abc', tag: 'abc', port: 4510, containerPort: 3000 };

    it('sends the bearer token and the release request, and maps the answer', async () => {
        const f = fakeFetch(() => ({
            body: { ok: true, stage: 'run', image: 'orbitron-app-dep1:abc', dockerfile: 'generated', buildSeconds: 41, log: 'done' },
        }));
        const rt = new RemoteRunnerRuntime('http://runner:4600/', 'token-0123456789abcdef', f.fn as any);
        const r = await rt.release(rel);
        expect(r).toEqual({
            ok: true,
            stage: 'run',
            image: 'orbitron-app-dep1:abc',
            dockerfile: 'generated',
            buildSeconds: 41,
            log: 'done',
            timedOut: false,
            platform: 'docker',
        });
        expect(f.calls[0]).toMatchObject({ url: 'http://runner:4600/v1/release', method: 'POST', body: rel });
        expect(f.calls[0].headers.authorization).toBe('Bearer token-0123456789abcdef');
    });

    it('sends a Kubernetes release with its manifests and reads where it stopped', async () => {
        const f = fakeFetch(() => ({
            body: {
                ok: false,
                stage: 'rollout',
                image: 'orbitron-app-dep1:abc',
                dockerfile: 'generated',
                buildSeconds: 9,
                log: 'CrashLoopBackOff',
                platform: 'kubernetes',
                namespace: 'orbitron-dep1',
                objects: 6,
                rolloutSeconds: 180,
            },
        }));
        const rt = new RemoteRunnerRuntime('http://runner:4600', 'token-0123456789abcdef', f.fn as any);
        const manifests = [{ apiVersion: 'apps/v1', kind: 'Deployment' }];
        const r = await rt.release({ ...rel, platform: 'kubernetes', manifests });
        expect(f.calls[0].body).toMatchObject({ platform: 'kubernetes', manifests });
        expect(r).toMatchObject({ ok: false, stage: 'rollout', platform: 'kubernetes', namespace: 'orbitron-dep1', objects: 6, rolloutSeconds: 180 });
    });

    it('reads the runner capabilities; an older runner without them can still release containers', async () => {
        const now = fakeFetch(() => ({ body: { release: true, kubernetes: true, provision: false, images: 'kind:orbitron' } }));
        expect(await new RemoteRunnerRuntime('http://runner:4600', 'token-0123456789abcdef', now.fn as any).capabilities()).toEqual({
            release: true,
            kubernetes: true,
            provision: false,
            cloud: false,
            images: 'kind:orbitron',
        });
        expect(now.calls[0]).toMatchObject({ url: 'http://runner:4600/v1/capabilities', method: 'GET' });
        const old = fakeFetch(() => ({ status: 404, body: { error: 'not found' } }));
        expect(await new RemoteRunnerRuntime('http://runner:4600', 'token-0123456789abcdef', old.fn as any).capabilities()).toEqual({
            release: true,
            kubernetes: false,
            provision: false,
            images: null,
        });
        const down = fakeFetch(() => ({ status: 401, body: { error: 'unauthorized' } }));
        expect((await new RemoteRunnerRuntime('http://runner:4600', 'token-0123456789abcdef', down.fn as any).capabilities()).release).toBe(false);
        expect(await new NoRuntime().capabilities()).toEqual({ release: false, kubernetes: false, provision: false, images: null });
    });

    it('validates names and ports before calling the runner', async () => {
        const f = fakeFetch(() => ({ body: {} }));
        const rt = new RemoteRunnerRuntime('http://runner:4600', 'token-0123456789abcdef', f.fn as any);
        await expect(rt.release({ ...rel, name: 'nginx' })).rejects.toThrow(/name/);
        await expect(rt.run({ name: 'orbitron-live-a', image: 'x', port: 80, containerPort: 80 })).rejects.toThrow(/Port/);
        await expect(rt.update('orbitron-live-a', { memoryMb: 99999 })).rejects.toThrow(/memoryMb/);
        expect(f.calls).toHaveLength(0);
    });

    it('turns runner errors into messages and a 404 inspect into null', async () => {
        const f = fakeFetch((c) =>
            c.url.includes('inspect') ? { status: 404, body: { error: 'not found' } } : { status: 409, body: { error: 'a release is already running' } },
        );
        const rt = new RemoteRunnerRuntime('http://runner:4600', 'token-0123456789abcdef', f.fn as any);
        expect(await rt.inspect('orbitron-live-a')).toBeNull();
        await expect(rt.restart('orbitron-live-a')).rejects.toThrow(/409.*already running/);
    });

    it('a probe that cannot reach the runner is reported as unreachable, not thrown', async () => {
        const rt = new RemoteRunnerRuntime('http://runner:4600', 'token-0123456789abcdef', async () => {
            throw new Error('ECONNREFUSED');
        });
        expect(await rt.probe(4510)).toMatchObject({ reachable: false, status: null });
    });

    it('scan and provision report an unavailable runner instead of throwing', async () => {
        const rt = new RemoteRunnerRuntime('http://runner:4600', 'token-0123456789abcdef', async () => {
            throw new Error('ECONNREFUSED');
        });
        expect(await rt.scan('checkov', [{ name: 'main.tf', content: '' }])).toMatchObject({ available: false });
        expect(await rt.provision('plan', { deployId: 'x', files: [] })).toMatchObject({ available: false });
    });
});

describe('nodeHttpFetch', () => {
    it('talks JSON over plain http', async () => {
        const server = http.createServer((req, res) => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ method: req.method, auth: req.headers.authorization }));
        });
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
        const port = (server.address() as any).port;
        const res = await nodeHttpFetch(`http://127.0.0.1:${port}/x`, { method: 'GET', headers: { authorization: 'Bearer t' } });
        expect(await res.json()).toEqual({ method: 'GET', auth: 'Bearer t' });
        server.close();
    });
});
