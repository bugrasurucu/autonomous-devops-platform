import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Deployment } from '../generated/prisma/client';
import { AgentRuntimeService } from '../agents/agent-runtime.service';
import { CloudService } from '../cloud/cloud.service';
import { GithubService } from '../github/github.service';
import { PrismaService } from '../prisma/prisma.service';
import { applyInfrastructure, provisionMode } from '../tools/provision';
import { VariablesService } from '../variables/variables.service';
import { Bundle, generateBundle, infraFilesForJobs } from './bundle';
import { describeChecks, verdict, verifyBundle } from './checks';
import { CostReport, estimateCost } from './cost';
import { deploymentCostUsd, deploymentsTotal, stageSeconds } from './metrics';
import { localstackFiles } from './provision';
import { ReleaseService } from './release.service';
import { analyzeRepository, publicReadToken, RepoAnalysis } from './repo-analyzer';
import { Check, CloudPlan, freshPipeline, Review, STAGES, StageId, StageRecord, StageStatus } from './types';

interface StageResult {
    status: StageStatus;
    summary: string;
    checks: Check[];
    review?: Review;
}

/** The saved plan of this run that would change a real account, if there is one. */
export function cloudPlanOf(d: Pick<Deployment, 'pipeline'>): CloudPlan | null {
    const stages = (d.pipeline as unknown as StageRecord[] | null) ?? [];
    const plan = stages.flatMap((s) => s.checks ?? []).find((c) => c.cloudPlan)?.cloudPlan;
    return plan && plan.create + plan.update > 0 ? plan : null;
}

/** Whether this run looked at a real account, with or without something to change there. */
export const usesCloudAccount = (d: Pick<Deployment, 'pipeline'>) =>
    ((d.pipeline as unknown as StageRecord[] | null) ?? []).some((s) => (s.checks ?? []).some((c) => c.id === 'cloud-plan'));

/** Production always, and any environment whose run would change a real AWS account. */
export const needsApproval = (d: Pick<Deployment, 'environment' | 'pipeline'>) => d.environment === 'production' || cloudPlanOf(d) !== null;

/**
 * Runs a deployment through its stages, in order, one deployment at a time per id. Every stage records the checks
 * that actually ran; a blocking failure stops the run, production waits for a person to approve before anything
 * is applied or released.
 */
@Injectable()
export class PipelineService implements OnModuleInit {
    private readonly logger = new Logger(PipelineService.name);
    private readonly active = new Set<string>();

    constructor(
        private readonly prisma: PrismaService,
        private readonly events: EventEmitter2,
        private readonly agents: AgentRuntimeService,
        private readonly github: GithubService,
        private readonly releases: ReleaseService,
        private readonly cloud: CloudService,
        private readonly variables: VariablesService,
    ) {}

    /** Runs that were in flight when the server stopped cannot finish; say so instead of leaving them "running". */
    async onModuleInit() {
        const stuck = await this.prisma.deployment.findMany({ where: { status: 'running' } }).catch(() => []);
        for (const d of stuck) {
            const stages = ((d.pipeline as unknown as StageRecord[] | null) ?? freshPipeline()).map((s) =>
                s.status === 'running' ? { ...s, status: 'failed', summary: 'interrupted by a server restart', finishedAt: new Date().toISOString() } : s,
            );
            await this.prisma.deployment.update({
                where: { id: d.id },
                data: { status: 'failed', error: 'Interrupted by a server restart; run it again.', pipeline: stages as any },
            });
        }
        if (stuck.length) this.logger.warn(`${stuck.length} interrupted deployment(s) marked failed`);
    }

    isActive(id: string) {
        return this.active.has(id);
    }

    /** Starts (or restarts) a deployment's pipeline in the background. */
    start(d: Deployment, from: StageId = 'analyze') {
        void this.execute(d.id, from).catch((e) => this.logger.error(`pipeline ${d.deployId} crashed: ${e?.stack ?? e}`));
    }

    /** Tells the owner's open pages that the deployment changed. */
    notify(d: Pick<Deployment, 'userId' | 'deployId' | 'status'>, extra: Record<string, unknown> = {}) {
        this.emit(d, extra);
    }

    private emit(d: Pick<Deployment, 'userId' | 'deployId' | 'status'>, extra: Record<string, unknown> = {}) {
        this.events.emit('deployment.updated', { userId: d.userId, deployId: d.deployId, status: d.status, ...extra });
    }

    private async activity(d: Deployment, text: string, type: 'info' | 'success' | 'warning' | 'error', agentId?: string | null) {
        // StatsService stores activity.new events
        this.events.emit('activity.new', { userId: d.userId, text, type, deployId: d.deployId, agentId: agentId ?? undefined });
    }

    private async setStage(id: string, stage: StageId, patch: Partial<StageRecord>): Promise<Deployment> {
        const d = await this.prisma.deployment.findUniqueOrThrow({ where: { id } });
        const stages = ((d.pipeline as unknown as StageRecord[] | null) ?? freshPipeline()).map((s) => (s.id === stage ? { ...s, ...patch } : s));
        const next = await this.prisma.deployment.update({ where: { id }, data: { pipeline: stages as any } });
        this.emit(next, { stage, stageStatus: patch.status });
        return next;
    }

    async execute(id: string, from: StageId) {
        if (this.active.has(id)) return;
        this.active.add(id);
        const started = Date.now();
        try {
            let d = await this.prisma.deployment.findUniqueOrThrow({ where: { id } });
            const fromIndex = STAGES.findIndex((s) => s.id === from);
            if (fromIndex === 0) {
                d = await this.prisma.deployment.update({
                    where: { id },
                    data: { status: 'running', error: null, pipeline: freshPipeline() as any, completedAt: null },
                });
            } else {
                d = await this.prisma.deployment.update({ where: { id }, data: { status: 'running', error: null } });
            }
            this.emit(d);

            for (const def of STAGES.slice(fromIndex)) {
                if (def.id === 'approval') {
                    const plan = cloudPlanOf(d);
                    if (needsApproval(d) && !d.approvedAt) {
                        await this.setStage(id, 'approval', {
                            status: 'waiting',
                            summary: plan
                                ? `Approving creates ${plan.create} and changes ${plan.update} resources in AWS account ${plan.account}, on that account's bill.`
                                : 'Production changes wait for a person to approve them.',
                            startedAt: new Date().toISOString(),
                        });
                        d = await this.prisma.deployment.update({ where: { id }, data: { status: 'awaiting_approval' } });
                        this.emit(d);
                        await this.activity(
                            d,
                            `${d.projectName}: waiting for approval to ${plan ? `change AWS account ${plan.account}` : 'apply and release to production'}`,
                            'warning',
                        );
                        this.events.emit('deploy.approval', { userId: d.userId, deployId: d.deployId, projectName: d.projectName, monthlyUsd: d.cost });
                        deploymentsTotal.inc({ provider: d.provider, environment: d.environment, result: 'awaiting_approval' });
                        return;
                    }
                    const summary = d.approvedAt ? `approved by ${d.approvedBy ?? 'a team member'}` : `not required for ${d.environment}`;
                    await this.setStage(id, 'approval', { status: 'passed', summary, finishedAt: new Date().toISOString() });
                    continue;
                }

                await this.setStage(id, def.id, { status: 'running', startedAt: new Date().toISOString(), summary: '' });
                let result: StageResult;
                const stageStart = Date.now();
                try {
                    result = await this.runStage(def.id, await this.prisma.deployment.findUniqueOrThrow({ where: { id } }));
                } catch (e: any) {
                    result = { status: 'failed', summary: String(e?.message ?? e).slice(0, 400), checks: [] };
                }
                stageSeconds.observe({ stage: def.id, status: result.status }, (Date.now() - stageStart) / 1000);
                d = await this.setStage(id, def.id, { ...result, finishedAt: new Date().toISOString() });
                if (result.status === 'failed') {
                    await this.discardPlan(d);
                    d = await this.prisma.deployment.update({
                        where: { id },
                        data: {
                            status: 'failed',
                            error: `${def.title}: ${result.summary}`,
                            duration: d.duration + Math.round((Date.now() - started) / 1000),
                            completedAt: new Date(),
                        },
                    });
                    this.emit(d);
                    await this.activity(d, `${d.projectName}: ${def.title.toLowerCase()} failed (${result.summary.slice(0, 140)})`, 'error', def.agentId);
                    deploymentsTotal.inc({ provider: d.provider, environment: d.environment, result: 'failed' });
                    this.events.emit('deploy.failed', {
                        userId: d.userId,
                        deployId: d.deployId,
                        projectName: d.projectName,
                        stage: def.id,
                        reason: result.summary,
                    });
                    return;
                }
            }

            d = await this.prisma.deployment.update({
                where: { id },
                data: { status: 'success', duration: d.duration + Math.round((Date.now() - started) / 1000), completedAt: new Date() },
            });
            this.emit(d);
            await this.activity(d, `${d.projectName}: pipeline finished`, 'success');
            deploymentsTotal.inc({ provider: d.provider, environment: d.environment, result: 'success' });
            this.events.emit('deploy.success', { userId: d.userId, deployId: d.deployId, projectName: d.projectName });
            this.events.emit('deploy.completed', { userId: d.userId, deployId: d.deployId, status: 'success' });
        } finally {
            this.active.delete(id);
        }
    }

    private async runStage(stage: StageId, d: Deployment): Promise<StageResult> {
        switch (stage) {
            case 'analyze':
                return this.analyze(d);
            case 'generate':
                return this.generate(d);
            case 'verify':
                return this.verify(d);
            case 'cost':
                return this.cost(d);
            case 'provision':
                return this.provision(d);
            case 'release':
                return this.release(d);
            default:
                return { status: 'skipped', summary: 'nothing to do', checks: [] };
        }
    }

    private async analyze(d: Deployment): Promise<StageResult> {
        if (!d.githubRepo) return { status: 'failed', summary: 'No repository was given', checks: [] };
        const token = await this.github.getRepoToken(d.userId);
        const t0 = Date.now();
        const a = await analyzeRepository(d.githubRepo, {
            ref: d.githubBranch || undefined,
            directory: d.repoDirectory,
            token: token ?? undefined,
            publicToken: publicReadToken(),
        });
        await this.prisma.deployment.update({ where: { id: d.id }, data: { analysis: a as any, commit: a.commit, githubBranch: a.ref } });
        const stack =
            [a.framework, a.runtime !== 'unknown' ? `${a.runtime}${a.runtimeVersion ? ` ${a.runtimeVersion}` : ''}` : null].filter(Boolean).join(' on ') ||
            'unknown stack';
        const summary = `${stack}, port ${a.port} (${a.portSource === 'dockerfile' ? 'from the Dockerfile' : 'framework default'})${a.databases.length ? `, uses ${a.databases.join(', ')}` : ''}${a.hasDockerfile ? ', has its own Dockerfile' : ''}`;
        const check: Check = {
            id: 'repository',
            tool: `${a.host} API`,
            executed: true,
            ok: a.runtime !== 'unknown' || a.hasDockerfile,
            blocking: false,
            summary: `${a.repo}${a.directory ? `/${a.directory}` : ''}@${a.ref}${a.commit ? ` (${a.commit.slice(0, 7)})` : ''}: ${a.rootFiles.length} entries at the root`,
            durationMs: Date.now() - t0,
        };
        return {
            status: check.ok ? 'passed' : 'warning',
            summary: check.ok ? summary : 'Could not tell how to build this repository; add a Dockerfile to it',
            checks: [check],
        };
    }

    private async generate(d: Deployment): Promise<StageResult> {
        const a = d.analysis as unknown as RepoAnalysis;
        const variables = (await this.variables.list(d.id)).map((v) => v.name);
        const bundle = generateBundle(a, { projectName: d.projectName, provider: d.provider, region: d.region, environment: d.environment, variables });
        await this.prisma.deployment.update({ where: { id: d.id }, data: { bundle: bundle as any } });
        const generated = bundle.files.filter((f) => f.origin === 'generated').length;
        const df =
            bundle.dockerfile.origin === 'missing'
                ? 'no Dockerfile'
                : `${bundle.dockerfile.origin === 'repository' ? "the repository's" : 'a generated'} Dockerfile`;
        const target = bundle.infraDir ? `OpenTofu for ${d.provider.toUpperCase()}` : 'Kubernetes manifests';
        return {
            status: bundle.dockerfile.origin === 'missing' ? 'warning' : 'passed',
            summary: `${generated} files generated: ${df}, ${target}, a GitHub Actions workflow${bundle.notes.length ? `. ${bundle.notes.join(' ')}` : ''}`,
            checks: [],
        };
    }

    private async verify(d: Deployment): Promise<StageResult> {
        const bundle = d.bundle as unknown as Bundle;
        const checks = await verifyBundle(bundle);
        // the account is only looked at once the generated files passed their own checks
        const cloudPlan = verdict(checks) === 'failed' ? null : await this.cloud.plan(d, bundle);
        if (cloudPlan) checks.push(cloudPlan);
        const status = verdict(checks);
        const ran = checks.filter((c) => c.executed).length;
        const summary = ran === 0 ? 'No scanner could run (start the runner or install the tools)' : describeChecks(checks);
        const findings = checks.flatMap((c) =>
            (c.findings ?? []).slice(0, 12).map((f) => `${c.tool} ${f.level} ${f.id}: ${f.message}${f.file ? ` (${f.file})` : ''}`),
        );
        const review = ran
            ? await this.agents.review(
                  d.userId,
                  'pipeline-agent',
                  'Review these scan results for a release. Say which findings block it and the fix for each.',
                  `${summary}\n${findings.join('\n')}`,
                  d.deployId,
              )
            : undefined;
        return { status, summary, checks, review };
    }

    private async cost(d: Deployment): Promise<StageResult> {
        const a = d.analysis as unknown as RepoAnalysis;
        const report: CostReport = estimateCost(d.provider, d.environment, a.databases.includes('postgresql'), d.budget);
        await this.prisma.deployment.update({ where: { id: d.id }, data: { costReport: report as any, cost: report.monthlyUsd } });
        deploymentCostUsd.set({ deploy_id: d.deployId, provider: d.provider, environment: d.environment }, report.monthlyUsd);
        const live = report.lines.filter((l) => l.source === 'live').length;
        const priced = report.lines.length
            ? `$${report.monthlyUsd.toFixed(2)}/month (${live ? `${live} of ${report.lines.length} lines at live prices` : 'list-price estimate'})`
            : 'no cloud charges priced';
        const check: Check = {
            id: 'budget',
            tool: 'budget gate',
            executed: report.lines.length > 0 && d.budget > 0,
            ok: report.withinBudget,
            blocking: true,
            summary: d.budget > 0 ? `${priced} against a $${d.budget.toFixed(2)} budget` : `${priced}; no budget set`,
        };
        const review = report.lines.length
            ? await this.agents.review(
                  d.userId,
                  'finops-agent',
                  'Explain this monthly cost in two or three lines and name the single change that would lower it most.',
                  `${report.lines.map((l) => `${l.service} (${l.sku}): $${l.monthlyUsd} [${l.source}] ${l.notes}`).join('\n')}\nExcluded: ${report.excluded.join(', ')}\nBudget: ${d.budget || 'none'}`,
                  d.deployId,
              )
            : undefined;
        if (report.withinBudget === false)
            return { status: 'failed', summary: `${priced} is over the $${d.budget.toFixed(2)} budget`, checks: [check], review };
        return { status: report.lines.length ? 'passed' : 'skipped', summary: check.summary, checks: [check], review };
    }

    /** A plan nobody will apply is removed from the runner. */
    async discardPlan(d: Pick<Deployment, 'deployId' | 'pipeline'>) {
        if (cloudPlanOf(d)) await this.cloud.discard(d.deployId);
    }

    private async provision(d: Deployment): Promise<StageResult> {
        const skipped = (summary: string): StageResult => ({
            status: 'skipped',
            summary,
            checks: [{ id: 'apply', tool: 'tofu apply', executed: false, ok: null, blocking: false, summary }],
        });
        if (d.provider !== 'aws') {
            return skipped(
                d.provider === 'kubernetes'
                    ? "Kubernetes has no infrastructure to provision: the release stage applies the manifests to the runner's cluster when it has one, and the generated workflow applies them to yours"
                    : `LocalStack emulates AWS only; the generated workflow applies this ${d.provider.toUpperCase()} infrastructure in your account`,
            );
        }
        if (await this.cloud.connectionFor(d)) {
            const planned = cloudPlanOf(d);
            if (planned) {
                const check = await this.cloud.apply(d, planned.digest);
                return { status: check.ok ? 'passed' : 'failed', summary: check.summary, checks: [check] };
            }
            const made = ((d.pipeline as unknown as StageRecord[]) ?? []).flatMap((s) => s.checks).find((c) => c.id === 'cloud-plan');
            await this.cloud.discard(d.deployId);
            return skipped(
                made?.ok ? 'the AWS account already matches the generated files' : 'there is no plan for the connected AWS account, so nothing is applied',
            );
        }
        if (provisionMode() === 'disabled') return skipped('PROVISION_MODE is not "localstack", so nothing is applied');
        const bundle = d.bundle as unknown as Bundle;
        const t0 = Date.now();
        const r = await applyInfrastructure(d.deployId, localstackFiles(infraFilesForJobs(bundle)), true, d.region);
        const check: Check = {
            id: 'apply',
            tool: 'tofu apply (LocalStack)',
            executed: r.executed,
            ok: r.ok,
            blocking: true,
            summary: r.summary,
            durationMs: Date.now() - t0,
        };
        if (!r.executed) return { status: 'skipped', summary: r.summary, checks: [check] };
        return {
            status: r.ok ? 'passed' : 'failed',
            summary: r.ok ? `${r.summary}; network, IAM, KMS and logging applied (LocalStack has no ECS, ELB or RDS)` : r.summary,
            checks: [check],
        };
    }

    private async release(d: Deployment): Promise<StageResult> {
        const out = await this.releases.release(d, await this.github.getRepoToken(d.userId));
        let review: Review | undefined;
        if (out.status === 'failed' && out.evidence) {
            review = await this.agents.review(
                d.userId,
                'sre-agent',
                'This release failed. From the output below, say what went wrong and how to fix it in the repository.',
                out.evidence.slice(-8000),
                d.deployId,
            );
        }
        if (out.status === 'passed') await this.activity(d, `${d.projectName}: release answering at ${out.release?.url}`, 'success', 'sre-agent');
        return { status: out.status, summary: out.summary, checks: out.checks, review };
    }
}
