import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { CloudConnection, Deployment } from '../generated/prisma/client';
import type { Bundle } from '../pipeline/bundle';
import { cloudFilesForJobs } from '../pipeline/bundle';
import { ENVIRONMENTS } from '../pipeline/targets';
import type { Check, Finding } from '../pipeline/types';
import { PrismaService } from '../prisma/prisma.service';
import type { ScanOutcome } from '../runtime/container-runtime';
import { TenantsService } from '../tenants/tenants.service';
import { firstLine, outputsFrom, parseJobOutput, summarizePlanJson } from '../tools/provision';
import { remoteScanner } from '../tools/scanners';
import { assumeRole, ROLE_ARN, StsError } from './aws-sts';
import { type Issuer, loadIssuer, mintToken, subjectOf } from './oidc';

const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;
/** Enough for a Multi-AZ database; a role's default maximum is one hour. */
const APPLY_SECONDS = 3600;
const PLAN_SECONDS = 900;

export const accountOf = (roleArn: string) => ROLE_ARN.exec(roleArn)?.[1] ?? 'unknown';

/**
 * Plans and applies a deployment's OpenTofu in the customer's own AWS account.
 *  - No cloud key is stored. Every job gets a fresh role session, obtained with a five-minute token signed here.
 *  - The plan is made before the approval, with a read-only session, and kept on the runner. Approval applies exactly
 *    that plan: OpenTofu refuses it when the state changed since, and the runner when the file did.
 *  - Only plans that create or update are applied. One that would delete or replace something is refused.
 */
@Injectable()
export class CloudService {
    private readonly logger = new Logger(CloudService.name);
    private readonly issuer: Issuer | null = loadIssuer();

    constructor(
        private readonly prisma: PrismaService,
        private readonly tenants: TenantsService,
    ) {}

    getIssuer(): Issuer {
        if (!this.issuer) throw new NotFoundException('This server is not an identity issuer');
        return this.issuer;
    }

    async overview(userId: string) {
        const org = await this.tenants.getOrCreateOrgForUser(userId);
        const rows = await this.prisma.cloudConnection.findMany({ where: { orgId: org.id }, orderBy: { environment: 'asc' } });
        return {
            issuer: this.issuer?.url ?? null,
            subjects: Object.fromEntries(ENVIRONMENTS.map((e) => [e, subjectOf(org.id, e)])),
            connections: rows.map((c) => this.view(c)),
        };
    }

    async save(userId: string, environment: string, input: { roleArn?: unknown; stateBucket?: unknown; stateRegion?: unknown }) {
        this.getIssuer();
        this.checkEnvironment(environment);
        const roleArn = text(input.roleArn);
        const stateBucket = text(input.stateBucket);
        const stateRegion = text(input.stateRegion);
        if (!ROLE_ARN.test(roleArn)) throw new BadRequestException('The role must look like arn:aws:iam::123456789012:role/name');
        if (!BUCKET.test(stateBucket)) throw new BadRequestException('That is not a valid S3 bucket name');
        if (!REGION.test(stateRegion)) throw new BadRequestException('The bucket region must look like us-east-1');
        const org = await this.tenants.getOrCreateOrgForUser(userId);
        await this.verifyTrust(org.id, environment, roleArn, stateRegion);
        const data = { roleArn, stateBucket, stateRegion, verifiedAt: new Date() };
        return this.view(
            await this.prisma.cloudConnection.upsert({
                where: { orgId_environment: { orgId: org.id, environment } },
                update: data,
                create: { orgId: org.id, environment, ...data },
            }),
        );
    }

    async remove(userId: string, environment: string) {
        const org = await this.tenants.getOrCreateOrgForUser(userId);
        const { count } = await this.prisma.cloudConnection.deleteMany({ where: { orgId: org.id, environment } });
        if (!count) throw new NotFoundException('No AWS account is connected for this environment');
        return { deleted: true };
    }

    /**
     * The role must accept this organization and refuse any other. A trust policy that forgets the subject would let every
     * organization on this server into the account, so such a role is not saved.
     */
    private async verifyTrust(orgId: string, environment: string, roleArn: string, region: string) {
        const attempt = (org: string) =>
            assumeRole({
                roleArn,
                region,
                token: mintToken(this.getIssuer(), subjectOf(org, environment)),
                session: 'orbitron-check',
                readOnly: true,
                seconds: PLAN_SECONDS,
            });
        try {
            await attempt(orgId);
        } catch (e) {
            throw new BadRequestException(`AWS did not accept the role: ${(e as Error).message}`);
        }
        try {
            await attempt(randomUUID());
        } catch (e) {
            if (e instanceof StsError && e.code === 'AccessDenied') return;
            throw new BadRequestException(`Could not check who else may use the role: ${(e as Error).message}`);
        }
        throw new BadRequestException(
            "The role's trust policy accepts any organization on this server. Add the condition on the token's subject (sub) and save again.",
        );
    }

    async connectionFor(d: Pick<Deployment, 'userId' | 'provider' | 'environment'>): Promise<CloudConnection | null> {
        if (d.provider !== 'aws' || !this.issuer) return null;
        const org = await this.tenants.getOrCreateOrgForUser(d.userId);
        const c = await this.prisma.cloudConnection.findUnique({ where: { orgId_environment: { orgId: org.id, environment: d.environment } } });
        return c?.verifiedAt ? c : null;
    }

    /** A plan against the real account, or null when none is connected for the environment. Changes nothing. */
    async plan(d: Deployment, bundle: Bundle): Promise<Check | null> {
        const c = await this.connectionFor(d);
        if (!c) return null;
        const account = accountOf(c.roleArn);
        const check = (over: Partial<Check>): Check => ({
            id: 'cloud-plan',
            tool: `tofu plan (AWS ${account})`,
            executed: true,
            ok: false,
            blocking: true,
            summary: '',
            ...over,
        });
        const t0 = Date.now();
        const o = await this.job('plan', d, c, { files: cloudFilesForJobs(bundle) });
        if (typeof o === 'string') return check({ executed: false, ok: null, summary: o });
        const durationMs = Date.now() - t0;
        if (o.timedOut) return check({ summary: 'the plan took too long and was stopped', durationMs });
        if (o.code !== 0) return check({ summary: `plan failed: ${firstLine(o.stderr)}`, durationMs });
        const digest = /@@@DIGEST@@@\s*([0-9a-f]{64})/.exec(o.stdout)?.[1];
        const { planJson } = parseJobOutput(o.stdout.replace(/@@@DIGEST@@@\s*[0-9a-f]*\s*/, ''));
        const parsed = readable(planJson);
        if (!digest || !parsed) return check({ summary: 'the plan could not be read, so it will not be applied', durationMs });
        const changes = summarizePlanJson(planJson);
        const counts = `+${changes.create} to add, ~${changes.update} to change, -${changes.delete} to destroy`;
        // what the approver decides on: every resource the plan touches, not only the counts
        const findings: Finding[] = changes.resources
            .filter((r) => r.actions.some((x) => ['create', 'update', 'delete'].includes(x)))
            .map((r) => ({
                id: r.actions.length > 1 ? 'replace' : r.actions[0],
                level: r.actions.includes('delete') ? 'warning' : 'info',
                message: r.address,
            }));
        // Two replacements lose nothing: a new revision of an ECS task definition, and a resource whose creation never finished
        const harmless = (r: (typeof changes.resources)[number]) =>
            r.actions.includes('create') && (r.address.startsWith('aws_ecs_task_definition.') || r.reason === 'replace_because_tainted');
        const what = changes.resources
            .filter((r) => r.actions.includes('delete') && !harmless(r))
            .map((r) => r.address);
        if (what.length) {
            return check({
                summary: `${counts}. Orbitron does not delete or replace resources in an AWS account (${what.slice(0, 3).join(', ')}${what.length > 3 ? ', ...' : ''}); apply this change with the generated workflow`,
                findings,
                durationMs,
            });
        }
        return check({
            ok: true,
            summary: `${counts} in AWS account ${account}`,
            durationMs,
            findings,
            cloudPlan: { digest, account, create: changes.create, update: changes.update },
        });
    }

    /** Applies the plan that was approved, and nothing else. */
    async apply(d: Deployment, digest: string): Promise<Check> {
        const c = await this.connectionFor(d);
        const check = (over: Partial<Check>): Check => ({
            id: 'apply',
            tool: c ? `tofu apply (AWS ${accountOf(c.roleArn)})` : 'tofu apply (AWS)',
            executed: true,
            ok: false,
            blocking: true,
            summary: '',
            ...over,
        });
        if (!d.approvedAt) return check({ executed: false, summary: 'not approved, so nothing was applied' });
        if (!c) return check({ executed: false, summary: 'the AWS account was disconnected after the plan was made; run the pipeline again' });
        const t0 = Date.now();
        const o = await this.job('apply', d, c, { digest });
        if (typeof o === 'string') return check({ executed: false, summary: o });
        const durationMs = Date.now() - t0;
        if (o.timedOut) return check({ summary: 'apply took too long and was stopped; run the pipeline again to see what is left to create', durationMs });
        if (o.code === 21) return check({ summary: 'the approved plan is no longer on the runner; run the pipeline again', durationMs });
        if (o.code !== 0) return check({ summary: `apply failed: ${firstLine(o.stderr)}`, durationMs });
        const url = outputsFrom(parseJobOutput(o.stdout).outputJson).load_balancer_url;
        return check({
            ok: true,
            summary: `the approved plan was applied${typeof url === 'string' ? `; ${url} answers once the generated workflow has pushed an image` : ''}`,
            durationMs,
        });
    }

    /** Forgets a plan that will not be applied. */
    async discard(deployId: string) {
        if (!this.issuer) return;
        await remoteScanner()
            ?.cloud({ action: 'discard', deployId })
            .catch((e) => this.logger.warn(`could not discard the plan of ${deployId}: ${e?.message ?? e}`));
    }

    /** The job's outcome, or the reason it could not start. */
    private async job(
        action: 'plan' | 'apply',
        d: Deployment,
        c: CloudConnection,
        extra: { files?: Array<{ name: string; content: string }>; digest?: string },
    ): Promise<ScanOutcome | string> {
        const runner = remoteScanner();
        if (!runner) return 'the runner is not connected';
        if (!(await runner.capabilities()).cloud) return 'the runner does not allow real accounts (RUNNER_PROVISION=aws)';
        try {
            const credentials = await assumeRole({
                roleArn: c.roleArn,
                region: c.stateRegion,
                token: mintToken(this.getIssuer(), subjectOf(c.orgId, c.environment)),
                session: `orbitron-${action}-${d.deployId}`,
                readOnly: action === 'plan',
                seconds: action === 'plan' ? PLAN_SECONDS : APPLY_SECONDS,
            });
            const o = await runner.cloud({
                action,
                deployId: d.deployId,
                region: d.region,
                // the key the generated workflow uses, so both work on one state
                backend: { bucket: c.stateBucket, key: (d.bundle as unknown as Bundle).stateKey ?? '', region: c.stateRegion },
                credentials,
                approved: action === 'apply',
                ...extra,
            });
            return o.available ? o : `the job could not run: ${firstLine(o.stderr)}`;
        } catch (e) {
            return { available: true, code: 1, stdout: '', stderr: `Error: ${(e as Error).message}`, timedOut: false };
        }
    }

    private checkEnvironment(environment: string) {
        if (!(ENVIRONMENTS as readonly string[]).includes(environment)) throw new BadRequestException(`Environment must be one of ${ENVIRONMENTS.join(', ')}`);
    }

    private view(c: CloudConnection) {
        return {
            environment: c.environment,
            account: accountOf(c.roleArn),
            roleArn: c.roleArn,
            stateBucket: c.stateBucket,
            stateRegion: c.stateRegion,
            verifiedAt: c.verifiedAt,
        };
    }
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function readable(json: string): boolean {
    try {
        return Array.isArray(JSON.parse(json).resource_changes ?? []);
    } catch {
        return false;
    }
}
