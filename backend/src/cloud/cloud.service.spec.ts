import { generateKeyPairSync } from 'crypto';
import { cloudFilesForJobs } from '../pipeline/bundle';
import { cloudPlanOf, needsApproval } from '../pipeline/pipeline.service';
import { stsEndpoint } from './aws-sts';
import { CloudService } from './cloud.service';

const runner = { capabilities: jest.fn(), cloud: jest.fn() };
let connected: any = runner;
jest.mock('../tools/scanners', () => ({ remoteScanner: () => connected }));

const ROLE = 'arn:aws:iam::123456789012:role/orbitron';
const CONNECTION = { orgId: 'org-1', environment: 'staging', roleArn: ROLE, stateBucket: 'state-bucket', stateRegion: 'eu-west-1', verifiedAt: new Date() };
const DIGEST = 'a'.repeat(64);
const BUNDLE: any = {
    infraDir: 'infra',
    stateKey: 'app-stg.tfstate',
    files: [
        { path: 'infra/main.tf', content: 'x' },
        { path: 'infra/backend.tf', content: 'y' },
        { path: 'Dockerfile', content: 'z' },
    ],
};
const DEPLOYMENT: any = {
    userId: 'u1',
    deployId: 'dep-1',
    provider: 'aws',
    environment: 'staging',
    region: 'us-east-1',
    approvedAt: new Date(),
    bundle: BUNDLE,
};
const outcome = (over = {}) => ({ available: true, code: 0, stdout: '', stderr: '', timedOut: false, ...over });
const planned = (changes: Array<[string, string[], string?]>) =>
    outcome({
        stdout: `@@@DIGEST@@@\n${DIGEST}\n@@@PLAN_JSON@@@\n${JSON.stringify({ resource_changes: changes.map(([address, actions, action_reason]) => ({ address, type: address.split('.')[0], action_reason, change: { actions } })) })}`,
    });

const OK = '<R><AccessKeyId>ASIA1</AccessKeyId><SecretAccessKey>s</SecretAccessKey><SessionToken>t</SessionToken></R>';
const DENIED = '<E><Code>AccessDenied</Code><Message>Not authorized</Message></E>';
const subject = (init: any) => JSON.parse(Buffer.from(init.body.get('WebIdentityToken').split('.')[1], 'base64url').toString()).sub as string;

describe('CloudService', () => {
    const env = { ...process.env };
    let sts: jest.SpyInstance;
    let trust: (sub: string) => boolean;
    let connection: any;
    let prisma: any;
    let svc: CloudService;

    beforeEach(() => {
        process.env.OIDC_ISSUER_URL = 'https://orbitron.example.com/api';
        process.env.OIDC_PRIVATE_KEY = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
        connected = runner;
        runner.capabilities.mockReset().mockResolvedValue({ cloud: true });
        runner.cloud.mockReset();
        trust = (sub) => sub === 'organization:org-1:environment:staging';
        sts = jest.spyOn(global, 'fetch').mockImplementation(async (_url, init: any) => {
            const ok = trust(subject(init));
            return new Response(ok ? OK : DENIED, { status: ok ? 200 : 403 });
        });
        connection = CONNECTION;
        prisma = { cloudConnection: { findUnique: jest.fn(async () => connection), upsert: jest.fn(async ({ create }: any) => create) } };
        svc = new CloudService(prisma, { getOrCreateOrgForUser: async () => ({ id: 'org-1' }) } as any);
    });
    afterEach(() => {
        sts.mockRestore();
        process.env = { ...env };
    });

    const input = { roleArn: ROLE, stateBucket: 'state-bucket', stateRegion: 'eu-west-1' };

    it('saves a role that trusts this organization only', async () => {
        expect(await svc.save('u1', 'staging', input)).toMatchObject({ account: '123456789012', environment: 'staging' });
        expect(sts).toHaveBeenCalledTimes(2);
    });

    it('does not save a role that refuses us, or one that accepts any organization', async () => {
        trust = () => false;
        await expect(svc.save('u1', 'staging', input)).rejects.toThrow('did not accept');
        trust = () => true;
        await expect(svc.save('u1', 'staging', input)).rejects.toThrow('any organization');
        expect(prisma.cloudConnection.upsert).not.toHaveBeenCalled();
    });

    it.each([
        ['role', { roleArn: 'arn:aws:iam::1:user/x' }],
        ['bucket', { stateBucket: 'Bad_Bucket' }],
        ['region', { stateRegion: 'moon' }],
    ])('refuses an invalid %s without calling AWS', async (_n, over) => {
        await expect(svc.save('u1', 'staging', { ...input, ...over })).rejects.toThrow();
        expect(sts).not.toHaveBeenCalled();
    });

    it('is not connected without an issuer, for another provider, or before the role was checked', async () => {
        expect(await svc.connectionFor({ ...DEPLOYMENT, provider: 'gcp' })).toBeNull();
        connection = { ...CONNECTION, verifiedAt: null };
        expect(await svc.plan(DEPLOYMENT, BUNDLE)).toBeNull();
        delete process.env.OIDC_ISSUER_URL;
        delete process.env.OIDC_PRIVATE_KEY;
        connection = CONNECTION;
        expect(await new CloudService(prisma, {} as any).connectionFor(DEPLOYMENT)).toBeNull();
    });

    it('plans with a read-only session, with the backend file, on the state the workflow uses', async () => {
        runner.cloud.mockResolvedValue(planned([['aws_vpc.main', ['create']]]));
        const check = await svc.plan(DEPLOYMENT, BUNDLE);
        expect(check).toMatchObject({
            ok: true,
            cloudPlan: { digest: DIGEST, account: '123456789012', create: 1, update: 0 },
            findings: [{ id: 'create', message: 'aws_vpc.main' }],
        });
        expect(sts.mock.calls[0][1].body.get('PolicyArns.member.1.arn')).toBe('arn:aws:iam::aws:policy/ReadOnlyAccess');
        const job = runner.cloud.mock.calls[0][0];
        expect(job).toMatchObject({ action: 'plan', approved: false, backend: { bucket: 'state-bucket', key: 'app-stg.tfstate', region: 'eu-west-1' } });
        expect(job.files.map((f: any) => f.name)).toEqual(['main.tf', 'backend.tf']);
        expect(cloudFilesForJobs(BUNDLE)).toHaveLength(2);
    });

    it('refuses a plan that deletes or replaces something, except a new task definition revision', async () => {
        runner.cloud.mockResolvedValue(planned([['aws_db_instance.main[0]', ['delete', 'create']]]));
        const refused = await svc.plan(DEPLOYMENT, BUNDLE);
        expect(refused).toMatchObject({ ok: false, blocking: true });
        expect(refused.cloudPlan).toBeUndefined();
        runner.cloud.mockResolvedValue(planned([['aws_ecs_task_definition.app[0]', ['create', 'delete']]]));
        expect(await svc.plan(DEPLOYMENT, BUNDLE)).toMatchObject({ ok: true });
        runner.cloud.mockResolvedValue(planned([['aws_ecs_task_definition.app[0]', ['delete']]]));
        expect(await svc.plan(DEPLOYMENT, BUNDLE)).toMatchObject({ ok: false });
    });

    it('finishes what a stopped apply left half made', async () => {
        runner.cloud.mockResolvedValue(planned([['aws_nat_gateway.main[0]', ['delete', 'create'], 'replace_because_tainted']]));
        expect(await svc.plan(DEPLOYMENT, BUNDLE)).toMatchObject({ ok: true, findings: [{ id: 'replace', message: 'aws_nat_gateway.main[0]' }] });
        runner.cloud.mockResolvedValue(planned([['aws_nat_gateway.main[0]', ['delete', 'create'], 'replace_because_cannot_update']]));
        expect(await svc.plan(DEPLOYMENT, BUNDLE)).toMatchObject({ ok: false });
    });

    it('does not call an unreadable or failed plan good', async () => {
        runner.cloud.mockResolvedValue(outcome({ stdout: `@@@DIGEST@@@\n${DIGEST}\n@@@PLAN_JSON@@@\n{"resource_ch` }));
        expect(await svc.plan(DEPLOYMENT, BUNDLE)).toMatchObject({ ok: false });
        runner.cloud.mockResolvedValue(outcome({ code: 11, stderr: 'Error: no access' }));
        expect((await svc.plan(DEPLOYMENT, BUNDLE)).summary).toContain('no access');
    });

    it('asks for no credentials when the runner does not allow real accounts', async () => {
        runner.capabilities.mockResolvedValue({ cloud: false });
        expect(await svc.plan(DEPLOYMENT, BUNDLE)).toMatchObject({ executed: false, ok: null });
        connected = null;
        expect(await svc.plan(DEPLOYMENT, BUNDLE)).toMatchObject({ executed: false });
        expect(sts).not.toHaveBeenCalled();
    });

    it('applies the approved digest, and nothing without an approval', async () => {
        expect(await svc.apply({ ...DEPLOYMENT, approvedAt: null }, DIGEST)).toMatchObject({ ok: false, executed: false });
        expect(runner.cloud).not.toHaveBeenCalled();
        runner.cloud.mockResolvedValue(outcome({ stdout: '@@@OUTPUT_JSON@@@\n{"load_balancer_url":{"value":"http://lb"}}' }));
        const check = await svc.apply(DEPLOYMENT, DIGEST);
        expect(check).toMatchObject({ ok: true });
        expect(check.summary).toContain('http://lb');
        expect(runner.cloud.mock.calls[0][0]).toMatchObject({ action: 'apply', digest: DIGEST, approved: true });
        expect(sts.mock.calls[0][1].body.get('PolicyArns.member.1.arn')).toBeNull();
    });

    it('reports a failed apply and a plan that is gone', async () => {
        runner.cloud.mockResolvedValue(outcome({ code: 21 }));
        expect((await svc.apply(DEPLOYMENT, DIGEST)).summary).toContain('no longer on the runner');
        runner.cloud.mockResolvedValue(outcome({ code: 12, stderr: 'Error: Saved plan is stale' }));
        expect(await svc.apply(DEPLOYMENT, DIGEST)).toMatchObject({ ok: false, summary: expect.stringContaining('stale') });
        connection = null;
        expect(await svc.apply(DEPLOYMENT, DIGEST)).toMatchObject({ ok: false, executed: false });
    });
});

describe('approval', () => {
    const run = (cloudPlan?: object): any => ({ environment: 'staging', pipeline: [{ id: 'verify', checks: [{ id: 'cloud-plan', cloudPlan }] }] });
    it('is needed in every environment once a run would change a real account', () => {
        expect(needsApproval(run())).toBe(false);
        expect(needsApproval(run({ digest: DIGEST, create: 0, update: 0 }))).toBe(false);
        expect(needsApproval(run({ digest: DIGEST, create: 1, update: 0 }))).toBe(true);
        expect(needsApproval({ environment: 'production', pipeline: null })).toBe(true);
        expect(cloudPlanOf({ pipeline: null })).toBeNull();
    });
});

it('talks to AWS itself unless a test on this machine says otherwise', () => {
    expect(stsEndpoint('eu-west-1', {})).toBe('https://sts.eu-west-1.amazonaws.com/');
    expect(stsEndpoint('eu-west-1', { AWS_STS_ENDPOINT: 'https://evil.example.com/' })).toBe('https://sts.eu-west-1.amazonaws.com/');
    expect(stsEndpoint('eu-west-1', { AWS_STS_ENDPOINT: 'http://127.0.0.1:1/', NODE_ENV: 'production' })).toBe('https://sts.eu-west-1.amazonaws.com/');
});
