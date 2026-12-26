import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Prisma, type Deployment } from '../generated/prisma/client';
import { randomBytes } from 'crypto';
import { isAdminEmail, monthStart, PLANS } from '../common/plans';
import { GithubService } from '../github/github.service';
import { compareProviders } from '../pipeline/cost';
import { Bundle, Provider, resolveTarget } from '../pipeline/bundle';
import { needsApproval, usesCloudAccount, PipelineService } from '../pipeline/pipeline.service';
import { openPullRequest } from '../pipeline/pull-request';
import { ReleaseService, variablesPending } from '../pipeline/release.service';
import { parseDirectory, parseRepoRef, RepoAnalysis } from '../pipeline/repo-analyzer';
import { ENVIRONMENTS, TARGETS } from '../pipeline/targets';
import type { ReleaseState } from '../pipeline/types';
import { PrismaService } from '../prisma/prisma.service';
import { destroyInfrastructure, provisionMode } from '../tools/provision';
import { RESERVED_VARIABLES, VariablesService } from '../variables/variables.service';

export interface CreateDeploymentInput {
    projectName?: string;
    repo: string;
    branch?: string;
    /** a folder of the repository, for one service of a monorepo */
    directory?: string;
    provider: string;
    region?: string;
    environment?: string;
    budget?: number;
}

@Injectable()
export class DeploymentsService {
    private readonly logger = new Logger(DeploymentsService.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly pipeline: PipelineService,
        private readonly releases: ReleaseService,
        private readonly github: GithubService,
        private readonly vars: VariablesService,
    ) {}

    targets() {
        return { targets: TARGETS, environments: ENVIRONMENTS, provisioning: provisionMode(), runner: this.releases.runtime().kind };
    }

    private async own(userId: string, deployId: string): Promise<Deployment> {
        const d = await this.prisma.deployment.findFirst({ where: { deployId, userId } });
        if (!d) throw new NotFoundException('Deployment not found');
        return d;
    }

    private busy(d: Deployment) {
        if (this.pipeline.isActive(d.id) || d.status === 'running')
            throw new ConflictException('The pipeline is running for this deployment; wait for it to finish');
    }

    async create(userId: string, input: CreateDeploymentInput) {
        const ref = parseRepoRef(String(input.repo ?? ''));
        if (!ref) throw new BadRequestException('Give a repository as owner/name or a GitHub, GitLab or Bitbucket URL');
        const provider = String(input.provider ?? '').toLowerCase();
        if (!TARGETS.some((t) => t.provider === provider))
            throw new BadRequestException(`Provider must be one of ${TARGETS.map((t) => t.provider).join(', ')}`);
        const environment = String(input.environment ?? 'production').toLowerCase();
        if (!(ENVIRONMENTS as readonly string[]).includes(environment)) throw new BadRequestException(`Environment must be one of ${ENVIRONMENTS.join(', ')}`);
        const budget = Number(input.budget ?? 0);
        if (!Number.isFinite(budget) || budget < 0 || budget > 1_000_000) throw new BadRequestException('Budget must be between 0 and 1,000,000 USD a month');
        const branch = input.branch?.trim() || undefined;
        if (branch && !/^[A-Za-z0-9._/-]{1,120}$/.test(branch)) throw new BadRequestException('Invalid branch name');
        const directory = parseDirectory(input.directory);
        if (directory === null) throw new BadRequestException('The directory must be a folder of the repository, such as apps/api');
        const { region } = resolveTarget(input.region, provider);

        const user = await this.prisma.user.findUnique({ where: { id: userId } });
        if (!user) throw new NotFoundException('User not found');
        const limit = isAdminEmail(user.email) ? -1 : (PLANS[user.plan] ?? PLANS.free).deploysPerMonth;
        if (limit !== -1) {
            const used = await this.prisma.deployment.count({ where: { userId, createdAt: { gte: monthStart() } } });
            if (used >= limit) throw new ForbiddenException(`Your ${user.plan} plan allows ${limit} deployments a month and ${used} were used`);
        }

        const projectName = (input.projectName?.trim() || (directory || ref.path).split('/').pop() || 'app').slice(0, 60);
        const d = await this.prisma.deployment.create({
            data: {
                userId,
                deployId: `dep-${randomBytes(5).toString('hex')}`,
                projectName,
                githubRepo: ref.host === 'github' ? ref.path : `https://${ref.host === 'gitlab' ? 'gitlab.com' : 'bitbucket.org'}/${ref.path}`,
                githubBranch: branch ?? null,
                repoDirectory: directory || null,
                provider: provider as Provider,
                region,
                environment,
                budget,
                status: 'pending',
            },
        });
        await this.prisma.user.update({ where: { id: userId }, data: { deployCount: { increment: 1 } } });
        this.pipeline.start(d);
        return d;
    }

    async list(userId: string, limit = 50) {
        const rows = await this.prisma.deployment.findMany({
            where: { userId },
            orderBy: { createdAt: 'desc' },
            take: Math.min(Math.max(limit, 1), 200),
            select: {
                id: true,
                deployId: true,
                projectName: true,
                githubRepo: true,
                githubBranch: true,
                repoDirectory: true,
                commit: true,
                status: true,
                provider: true,
                region: true,
                environment: true,
                budget: true,
                cost: true,
                duration: true,
                release: true,
                error: true,
                createdAt: true,
                completedAt: true,
                pipeline: true,
            },
        });
        return rows.map(({ pipeline, release, ...r }) => {
            const rel = release as unknown as ReleaseState | null;
            return {
                ...r,
                release: rel ? { status: rel.status, url: rel.url, image: rel.image } : null,
                stage: ((pipeline as any[]) ?? []).find((s) => ['running', 'waiting', 'failed'].includes(s.status))?.id ?? null,
            };
        });
    }

    async get(userId: string, deployId: string) {
        const d = await this.own(userId, deployId);
        return { ...d, active: this.pipeline.isActive(d.id), needsApproval: needsApproval(d) };
    }

    async approve(userId: string, deployId: string) {
        const d = await this.own(userId, deployId);
        if (d.status !== 'awaiting_approval') throw new BadRequestException('This deployment is not waiting for approval');
        const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
        const next = await this.prisma.deployment.update({ where: { id: d.id }, data: { approvedBy: user?.email ?? userId, approvedAt: new Date() } });
        this.pipeline.start(next, 'approval');
        return { ok: true };
    }

    async reject(userId: string, deployId: string, reason?: string) {
        const d = await this.own(userId, deployId);
        if (d.status !== 'awaiting_approval') throw new BadRequestException('This deployment is not waiting for approval');
        const stages = ((d.pipeline as any[]) ?? []).map((s) =>
            s.id === 'approval'
                ? { ...s, status: 'failed', summary: `rejected${reason ? `: ${String(reason).slice(0, 200)}` : ''}`, finishedAt: new Date().toISOString() }
                : s,
        );
        const next = await this.prisma.deployment.update({
            where: { id: d.id },
            data: { status: 'cancelled', pipeline: stages, error: 'Rejected at approval', completedAt: new Date() },
        });
        await this.pipeline.discardPlan(d);
        this.pipeline.notify(next);
        return { ok: true };
    }

    /** Runs the whole pipeline again against the branch head. Production needs a fresh approval. */
    async rerun(userId: string, deployId: string) {
        const d = await this.own(userId, deployId);
        this.busy(d);
        const next = await this.prisma.deployment.update({ where: { id: d.id }, data: { approvedAt: null, approvedBy: null, commit: null } });
        this.pipeline.start(next, 'analyze');
        return { ok: true };
    }

    async rollback(userId: string, deployId: string, image?: string) {
        const d = await this.own(userId, deployId);
        this.busy(d);
        try {
            return await this.releases.rollback(d, image);
        } catch (e: any) {
            throw new BadRequestException(e.message);
        }
    }

    async restart(userId: string, deployId: string) {
        const d = await this.own(userId, deployId);
        this.busy(d);
        if (!d.release) throw new BadRequestException('This deployment has not been released');
        return this.releases.restart(d);
    }

    async stop(userId: string, deployId: string) {
        const d = await this.own(userId, deployId);
        this.busy(d);
        return { release: await this.releases.stop(d) };
    }

    async logs(userId: string, deployId: string, tail = 100) {
        const d = await this.own(userId, deployId);
        return { lines: await this.releases.logs(d, Math.min(Math.max(tail, 1), 200)) };
    }

    async status(userId: string, deployId: string) {
        const d = await this.own(userId, deployId);
        const state = d.release as unknown as ReleaseState | null;
        if (!state) return { release: null, container: null, probe: null };
        const [container, probe] = await Promise.all([this.releases.runtime().inspect(state.container), this.releases.probe(d)]);
        return { release: state, container, probe };
    }

    /** The names of the app's variables, never a value, and whether what runs was started with other ones. */
    async variables(userId: string, deployId: string) {
        const d = await this.own(userId, deployId);
        const variables = await this.vars.list(d.id);
        const known = new Set([...variables.map((v) => v.name), ...RESERVED_VARIABLES.keys()]);
        const named = (d.analysis as unknown as RepoAnalysis | null)?.envKeys ?? [];
        return { variables, suggested: [...new Set(named)].filter((name) => !known.has(name)), pending: variablesPending(d) };
    }

    /** Stored at once, also while the pipeline runs; the app gets them with its next start. */
    async saveVariables(userId: string, deployId: string, input: unknown) {
        const d = await this.own(userId, deployId);
        await this.vars.save(d.id, input);
        return this.variables(userId, deployId);
    }

    async removeVariable(userId: string, deployId: string, name: string) {
        const d = await this.own(userId, deployId);
        if (!(await this.vars.remove(d.id, name))) throw new NotFoundException('There is no such variable');
        return this.variables(userId, deployId);
    }

    async compare(userId: string, deployId: string) {
        const d = await this.own(userId, deployId);
        const a = d.analysis as unknown as RepoAnalysis | null;
        return compareProviders(d.environment, Boolean(a?.databases.includes('postgresql')));
    }

    async pullRequest(userId: string, deployId: string) {
        const d = await this.own(userId, deployId);
        const a = d.analysis as unknown as RepoAnalysis | null;
        const bundle = d.bundle as unknown as Bundle | null;
        if (!a || !bundle) throw new BadRequestException('The bundle has not been generated yet');
        if (a.host !== 'github') throw new BadRequestException('Pull requests are supported for GitHub repositories');
        const token = await this.github.getRepoToken(userId);
        if (!token) throw new BadRequestException('Connect GitHub with an access token that can write to this repository');
        const checks = ((d.pipeline as any[]) ?? []).find((s) => s.id === 'verify')?.summary ?? 'not scanned';
        try {
            return await openPullRequest({
                repo: a.repo,
                base: a.ref,
                branch: `orbitron/${d.deployId}`,
                title: `Deployment files for ${d.provider.toUpperCase()} (${d.environment})`,
                body: [
                    `Generated by Orbitron for deployment \`${d.deployId}\` from ${a.commit ? `commit ${a.commit.slice(0, 7)}` : a.ref}.`,
                    '',
                    `Scans: ${checks}`,
                    d.cost ? `Estimated cost: $${d.cost.toFixed(2)}/month` : '',
                    '',
                    `Before merging, set the repository variables the workflow reads (see \`${bundle.files.find((f) => f.path.startsWith('.github/workflows/'))?.path ?? '.github/workflows/deploy.yml'}\`).`,
                ]
                    .filter((l) => l !== '')
                    .join('\n'),
                files: bundle.files,
                directory: a.directory,
                token,
            });
        } catch (e: any) {
            throw new BadRequestException(e.message);
        }
    }

    /** Destroys what Orbitron created for the deployment: LocalStack resources, the container and its images. */
    async destroy(userId: string, deployId: string) {
        const d = await this.own(userId, deployId);
        this.busy(d);
        const results: Array<{ step: string; summary: string }> = [];
        // Orbitron never deletes in a real account; say what stays instead of implying it is gone
        const inAccount = usesCloudAccount(d);
        if (inAccount) {
            await this.pipeline.discardPlan(d);
            results.push({
                step: 'infrastructure',
                summary: `resources in your AWS account were not touched: remove them with "tofu destroy" in the generated infra folder`,
            });
        } else if (d.provider === 'aws' && provisionMode() !== 'disabled') {
            const r = await destroyInfrastructure(d.deployId, true);
            results.push({ step: 'infrastructure', summary: r.summary });
        }
        if (d.release) {
            await this.releases.removeAll(d);
            const state = d.release as unknown as ReleaseState;
            await this.prisma.deployment.update({ where: { id: d.id }, data: { release: { ...state, status: 'stopped', url: null, image: null } as any } });
            this.pipeline.notify(d, { release: 'stopped' });
            results.push({
                step: 'release',
                summary:
                    state.platform === 'kubernetes'
                        ? `removed ${state.container}, its images and namespace ${state.namespace}`
                        : `removed ${state.container} and its images`,
            });
        }
        return { results };
    }

    /** Before an account is deleted: remove every container and image its deployments left on the runner. */
    @OnEvent('account.deleting', { promisify: true })
    async removeAllFor({ userId }: { userId: string }) {
        const rows = await this.prisma.deployment.findMany({ where: { userId, NOT: { release: { equals: Prisma.DbNull } } } });
        for (const d of rows) {
            await this.releases.removeAll(d).catch((e) => this.logger.warn(`could not remove the release of ${d.deployId}: ${e?.message ?? e}`));
        }
    }

    async remove(userId: string, deployId: string) {
        const d = await this.own(userId, deployId);
        this.busy(d);
        const destroyed = await this.destroy(userId, deployId);
        await this.prisma.deployment.delete({ where: { id: d.id } });
        return { deleted: true, ...destroyed };
    }
}
