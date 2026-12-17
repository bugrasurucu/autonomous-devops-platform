import { RemoteRunnerRuntime, setContainerRuntime } from '../runtime/container-runtime';
import { applyInfrastructure, destroyInfrastructure, parseJobOutput, planInfrastructure } from './provision';

const PLAN = JSON.stringify({
    resource_changes: [
        { address: 'aws_s3_bucket.b', change: { actions: ['create'] } },
        { address: 'aws_vpc.v', change: { actions: ['create'] } },
    ],
});
const OUT = JSON.stringify({ bucket: { value: 'my-bucket', sensitive: false }, pw: { value: 'x', sensitive: true } });
const okStdout = (withOutputs: boolean) => `@@@PLAN_JSON@@@\n${PLAN}\n${withOutputs ? `@@@OUTPUT_JSON@@@\n${OUT}\n` : ''}`;
const TF = [{ name: 'main.tf', content: 'resource "aws_s3_bucket" "b" {}' }];

describe('provisioning via runner jobs', () => {
    let requests: Array<{ url: string; body: any }>;
    let respond: (body: any) => { status: number; json: any };

    beforeEach(() => {
        process.env.PROVISION_MODE = 'localstack';
        delete process.env.SCAN_MODE;
        requests = [];
        respond = () => ({ status: 200, json: { available: true, code: 0, stdout: okStdout(true), stderr: '' } });
        const fetchFn = async (url: string, init: any) => {
            requests.push({ url, body: JSON.parse(init.body) });
            const r = respond(requests[requests.length - 1].body);
            return { ok: r.status < 300, status: r.status, json: async () => r.json };
        };
        setContainerRuntime(new RemoteRunnerRuntime('http://runner:4600', 'token-token-token-1', fetchFn as any));
    });
    afterEach(() => {
        setContainerRuntime(null);
        delete process.env.PROVISION_MODE;
        delete process.env.SCAN_MODE;
    });

    it('parses the job output markers', () => {
        expect(parseJobOutput(okStdout(true))).toEqual({ planJson: PLAN, outputJson: OUT });
        expect(parseJobOutput(okStdout(false))).toEqual({ planJson: PLAN, outputJson: '' });
        expect(parseJobOutput('garbage')).toEqual({ planJson: '', outputJson: '' });
    });

    it('plan: sends only .tf files and a sanitized deployment id, reports +N from the plan JSON', async () => {
        respond = () => ({ status: 200, json: { available: true, code: 0, stdout: okStdout(false), stderr: '' } });
        const r = await planInfrastructure('DEP-1/../x', [...TF, { name: 'run.sh', content: 'rm -rf /' }], 'eu-west-1');
        expect(requests[0].url).toBe('http://runner:4600/v1/provision');
        expect(requests[0].body).toMatchObject({ action: 'plan', deployId: 'DEP-1x', region: 'eu-west-1', files: TF, approved: false });
        expect(r).toMatchObject({ executed: true, ok: true, summary: '+2 to add, ~0 to change, -0 to destroy (LocalStack)' });
    });

    it('apply: needs approval before the runner is ever contacted, then returns real outputs (sensitive masked)', async () => {
        const blocked = await applyInfrastructure('DEP-1', TF, false);
        expect(blocked).toMatchObject({ executed: false, ok: null });
        expect(requests).toEqual([]);

        const r = await applyInfrastructure('DEP-1', TF, true);
        expect(requests[0].body).toMatchObject({ action: 'apply', approved: true });
        expect(r).toMatchObject({ executed: true, ok: true, outputs: { bucket: 'my-bucket', pw: '(sensitive)' } });
        expect(r.summary).toContain('applied');
    });

    it('destroy: needs approval, sends no files, and maps "no state" to not run', async () => {
        expect((await destroyInfrastructure('DEP-1', false)).executed).toBe(false);
        expect(requests).toEqual([]);

        respond = () => ({ status: 200, json: { available: true, code: 20, stdout: '', stderr: 'no provisioned state found' } });
        const none = await destroyInfrastructure('DEP-1', true);
        expect(requests[0].body).toMatchObject({ action: 'destroy', approved: true, files: [] });
        expect(none).toMatchObject({ executed: false, ok: null });

        respond = () => ({ status: 200, json: { available: true, code: 0, stdout: '', stderr: '' } });
        expect(await destroyInfrastructure('DEP-1', true)).toMatchObject({ executed: true, ok: true });
    });

    it('maps job failures honestly and never reports success for them', async () => {
        const cases: Array<[number, string]> = [
            [10, 'init failed'],
            [11, 'plan failed'],
            [12, 'apply failed'],
            [13, 'destroy failed'],
            [99, 'job exited with code 99'],
        ];
        for (const [code, text] of cases) {
            respond = () => ({ status: 200, json: { available: true, code, stdout: '', stderr: 'Error: boom\n' } });
            const action = code === 13 ? destroyInfrastructure('D', true) : code === 12 ? applyInfrastructure('D', TF, true) : planInfrastructure('D', TF);
            const r = await action;
            expect(r).toMatchObject({ executed: true, ok: false });
            expect(r.summary).toContain(text);
        }
        respond = () => ({ status: 200, json: { available: true, code: 137, stdout: '', stderr: '', timedOut: true } });
        expect(await planInfrastructure('D', TF)).toMatchObject({ executed: true, ok: false, summary: 'provisioning job timed out' });
    });

    it('is NOT RUN when the runner has provisioning disabled, is unreachable, or the image is missing', async () => {
        respond = () => ({ status: 403, json: { error: 'provisioning is disabled on this runner' } });
        const off = await planInfrastructure('D', TF);
        expect(off).toMatchObject({ executed: false, ok: null });
        expect(off.summary).toContain('disabled on this runner');

        respond = () => ({ status: 200, json: { available: false, code: 1, stdout: '', stderr: 'scanner image orbitron-scanner:latest not found' } });
        expect(await applyInfrastructure('D', TF, true)).toMatchObject({ executed: false, ok: null });
    });

    it('does nothing when PROVISION_MODE is disabled, and SCAN_MODE=local bypasses the runner', async () => {
        delete process.env.PROVISION_MODE;
        expect((await planInfrastructure('D', TF)).executed).toBe(false);
        expect((await applyInfrastructure('D', TF, true)).executed).toBe(false);
        expect((await destroyInfrastructure('D', true)).executed).toBe(false);
        expect(requests).toEqual([]);

        process.env.PROVISION_MODE = 'localstack';
        process.env.SCAN_MODE = 'local';
        const original = process.env.PATH;
        process.env.PATH = '/nonexistent';
        try {
            expect((await planInfrastructure('D', TF)).summary).toContain('not installed');
        } finally {
            process.env.PATH = original;
        }
        expect(requests).toEqual([]);
    });
});
