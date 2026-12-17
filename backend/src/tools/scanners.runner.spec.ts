import { RemoteRunnerRuntime, setContainerRuntime } from '../runtime/container-runtime';
import { runCheckov, runHadolint, runIacValidate, selectArtifacts } from './scanners';

/** The scan path used when RUNNER_URL is configured: jobs go to the runner, nothing runs in the API process. */
describe('external-tools via the runner', () => {
    let requests: Array<{ url: string; body: any }>;
    let respond: (body: any) => { status: number; json: any };

    beforeEach(() => {
        requests = [];
        respond = () => ({ status: 200, json: { available: true, code: 0, stdout: '', stderr: '' } });
        const fetchFn = async (url: string, init: any) => {
            requests.push({ url, body: JSON.parse(init.body) });
            const r = respond(requests[requests.length - 1].body);
            return { ok: r.status < 300, status: r.status, json: async () => r.json };
        };
        setContainerRuntime(new RemoteRunnerRuntime('http://runner:4600', 'token-token-token-1', fetchFn as any));
        delete process.env.SCAN_MODE;
    });
    afterEach(() => {
        setContainerRuntime(null);
        delete process.env.SCAN_MODE;
    });

    it('sends only sanitized files and parses a checkov report', async () => {
        respond = () => ({
            status: 200,
            json: {
                available: true,
                code: 1,
                stderr: '',
                stdout: JSON.stringify({
                    summary: { passed: 3, failed: 2 },
                    results: { failed_checks: [{ check_id: 'CKV_A', check_name: 'n', file_path: '/x.tf' }] },
                }),
            },
        });
        const res = await runCheckov([
            { name: 'main.tf', content: 'ok' },
            { name: '../escape.tf', content: 'bad' },
            { name: '/abs.tf', content: 'bad' },
        ]);
        expect(requests).toHaveLength(1);
        expect(requests[0].url).toBe('http://runner:4600/v1/scan');
        expect(requests[0].body).toEqual({ tool: 'checkov', files: [{ name: 'main.tf', content: 'ok' }] });
        expect(res).toMatchObject({ executed: true, ok: false, summary: '3 passed, 2 failed' });
    });

    it('validate: sends only .tf files, maps init failure (exit 10) and valid output', async () => {
        respond = () => ({ status: 200, json: { available: true, code: 10, stdout: '', stderr: 'Error: Failed to query available provider packages\nmore' } });
        const failed = await runIacValidate([
            { name: 'main.tf', content: 'x' },
            { name: 'README.md', content: 'y' },
        ]);
        expect(requests[0].body.files.map((f: any) => f.name)).toEqual(['main.tf']);
        expect(failed).toMatchObject({ executed: true, ok: false });
        expect(failed.summary).toContain('init failed: Error: Failed to query');

        respond = () => ({ status: 200, json: { available: true, code: 0, stderr: '', stdout: '{"error_count":0,"warning_count":1,"diagnostics":[]}' } });
        expect(await runIacValidate([{ name: 'main.tf', content: 'x' }])).toMatchObject({ executed: true, ok: true, summary: 'valid (1 warnings)' });
    });

    it('hadolint: sends only Dockerfiles and counts findings', async () => {
        respond = () => ({ status: 200, json: { available: true, code: 1, stderr: '', stdout: '[{"code":"DL3018"},{"code":"DL3006"}]' } });
        const res = await runHadolint([
            { name: 'Dockerfile', content: 'FROM x' },
            { name: 'main.tf', content: 'y' },
        ]);
        expect(requests[0].body.files).toEqual([{ name: 'Dockerfile', content: 'FROM x' }]);
        expect(res).toMatchObject({ executed: true, ok: false, summary: '2 finding(s)' });
    });

    it('never calls the runner when there is nothing to scan', async () => {
        expect((await runCheckov([{ name: '../x', content: '' }])).executed).toBe(false);
        expect((await runIacValidate([{ name: 'a.txt', content: '' }])).executed).toBe(false);
        expect((await runHadolint([{ name: 'main.tf', content: '' }])).executed).toBe(false);
        expect(requests).toEqual([]);
    });

    it('reports NOT RUN (executed=false) when the job cannot run, and a timeout is not a pass', async () => {
        respond = () => ({
            status: 200,
            json: { available: false, code: 1, stdout: '', stderr: 'scanner image orbitron-scanner:latest not found - build it' },
        });
        const na = await runCheckov([{ name: 'main.tf', content: 'x' }]);
        expect(na).toMatchObject({ executed: false, ok: null });
        expect(na.summary).toContain('not found');

        respond = () => ({ status: 200, json: { available: true, code: 137, stdout: '', stderr: '', timedOut: true } });
        expect(await runCheckov([{ name: 'main.tf', content: 'x' }])).toMatchObject({ executed: true, ok: null, summary: 'scanner job timed out' });

        respond = () => ({ status: 401, json: { error: 'unauthorized' } });
        expect((await runCheckov([{ name: 'main.tf', content: 'x' }])).executed).toBe(false);
    });

    it('SCAN_MODE=local bypasses the runner', async () => {
        process.env.SCAN_MODE = 'local';
        const original = process.env.PATH;
        process.env.PATH = '/nonexistent';
        try {
            expect((await runCheckov([{ name: 'main.tf', content: 'x' }])).summary).toContain('not installed');
        } finally {
            process.env.PATH = original;
        }
        expect(requests).toEqual([]);
    });

    it('selectArtifacts enforces count, per-file and total size limits', () => {
        const big = 'x'.repeat(200 * 1024);
        const files = Array.from({ length: 30 }, (_, i) => ({ name: `f${i}.tf`, content: big }));
        const sel = selectArtifacts(files);
        expect(sel.length).toBeLessThanOrEqual(20); // 4 MB total / 200 KB
        expect(selectArtifacts([{ name: 'a.tf', content: 'x'.repeat(300 * 1024) }])).toEqual([]);
    });
});
