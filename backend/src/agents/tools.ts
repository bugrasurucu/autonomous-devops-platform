import type { PrismaService } from '../prisma/prisma.service';
import { Bundle, infraFilesForJobs } from '../pipeline/bundle';
import { verifyBundle } from '../pipeline/checks';
import { compareProviders, estimateCost } from '../pipeline/cost';
import { analyzeRepository, publicReadToken } from '../pipeline/repo-analyzer';
import { localstackFiles } from '../pipeline/provision';
import type { ReleaseState } from '../pipeline/types';
import { ContainerRuntime } from '../runtime/container-runtime';
import { planInfrastructure } from '../tools/provision';
import type { VariablesService } from '../variables/variables.service';

/**
 * The tools an agent can call when it is run with a task. Every tool does real work against a deployment the
 * user owns (or a public repository) and returns what happened; none of them returns prepared text.
 */
export interface ToolContext {
    userId: string;
    deployId?: string;
    prisma: PrismaService;
    runtime: ContainerRuntime;
    variables: Pick<VariablesService, 'hide'>;
    githubToken: string | null;
}

export interface ToolSpec {
    name: string;
    description: string;
    /** parameter name -> description; all optional unless the description says required */
    input: Record<string, string>;
    needsDeployment: boolean;
    run(input: Record<string, any>, ctx: ToolContext, deployment: any | null): Promise<unknown>;
}

const MAX_FILE_CHARS = 8000;

async function loadBundle(deployment: any): Promise<Bundle> {
    if (!deployment?.bundle) throw new Error('This deployment has no generated bundle yet');
    return deployment.bundle as Bundle;
}

export const TOOLS: ToolSpec[] = [
    {
        name: 'repo.analyze',
        description: 'Reads a GitHub, GitLab or Bitbucket repository and reports runtime, framework, port, databases and build files.',
        input: { repo: 'repository URL or owner/name (required)', ref: 'branch or commit', directory: 'folder of one service in a monorepo, such as apps/api' },
        needsDeployment: false,
        run: async (i, ctx) =>
            analyzeRepository(String(i.repo ?? ''), {
                ref: i.ref,
                directory: typeof i.directory === 'string' ? i.directory : undefined,
                token: ctx.githubToken ?? undefined,
                publicToken: publicReadToken(),
            }),
    },
    {
        name: 'bundle.show',
        description: 'Lists the files generated for the deployment, or returns one file when `path` is given.',
        input: { path: 'file path from the list' },
        needsDeployment: true,
        run: async (i, _ctx, d) => {
            const b = await loadBundle(d);
            if (!i.path) return { files: b.files.map((f) => ({ path: f.path, origin: f.origin, bytes: f.content.length })), notes: b.notes };
            const f = b.files.find((x) => x.path === i.path);
            if (!f) return { error: `No file ${i.path}` };
            return {
                path: f.path,
                origin: f.origin,
                content: f.content.length > MAX_FILE_CHARS ? `${f.content.slice(0, MAX_FILE_CHARS)}\n... (truncated)` : f.content,
            };
        },
    },
    ...(['validate', 'checkov', 'hadolint'] as const).map((tool): ToolSpec => ({
        name: `scan.${tool}`,
        description: {
            validate: 'Runs `tofu validate` on the infrastructure files.',
            checkov: 'Runs Checkov on all generated files.',
            hadolint: 'Runs Hadolint on the Dockerfile.',
        }[tool],
        input: {},
        needsDeployment: true,
        run: async (_i, _ctx, d) => {
            const checks = await verifyBundle(await loadBundle(d));
            return checks.find((c) => c.id === tool) ?? { executed: false, summary: `nothing for ${tool} to scan` };
        },
    })),
    {
        name: 'iac.plan',
        description: 'Runs `tofu plan` for the AWS infrastructure against LocalStack and returns the planned changes. Changes nothing.',
        input: {},
        needsDeployment: true,
        run: async (_i, _ctx, d) => {
            if (d.provider !== 'aws') return { executed: false, summary: `LocalStack emulates AWS only; this deployment targets ${d.provider}` };
            const b = await loadBundle(d);
            return planInfrastructure(d.deployId, localstackFiles(infraFilesForJobs(b)), d.region);
        },
    },
    {
        name: 'cost.estimate',
        description: 'Prices what the deployment provisions per month, line by line, and compares it with the budget.',
        input: { provider: 'aws | gcp | azure (defaults to the deployment)', environment: 'production | staging | development' },
        needsDeployment: true,
        run: async (i, _ctx, d) => {
            const hasPg = Boolean(d.analysis?.databases?.includes('postgresql'));
            return estimateCost(i.provider ?? d.provider, i.environment ?? d.environment, hasPg, d.budget);
        },
    },
    {
        name: 'cost.compare',
        description: 'Prices the same workload on AWS, Google Cloud and Azure.',
        input: { environment: 'production | staging | development', postgres: 'true when the app needs PostgreSQL' },
        needsDeployment: false,
        run: async (i, _ctx, d) =>
            compareProviders(
                i.environment ?? d?.environment ?? 'production',
                i.postgres === undefined ? Boolean(d?.analysis?.databases?.includes('postgresql')) : String(i.postgres) === 'true',
            ),
    },
    {
        name: 'release.status',
        description: 'Inspects the running release container and probes its HTTP port.',
        input: {},
        needsDeployment: true,
        run: async (_i, ctx, d) => {
            const r = d.release as ReleaseState | null;
            if (!r) return { error: 'This deployment has not been released' };
            const [info, probe] = await Promise.all([ctx.runtime.inspect(r.container), ctx.runtime.probe(r.port)]);
            return { release: { image: r.image, status: r.status, url: r.url }, container: info, probe };
        },
    },
    {
        name: 'release.logs',
        description: "Returns the last lines the release container wrote, with the values of the app's variables hidden.",
        input: { tail: 'number of lines, at most 200' },
        needsDeployment: true,
        run: async (i, ctx, d) => {
            const r = d.release as ReleaseState | null;
            if (!r) return { error: 'This deployment has not been released' };
            const lines = await ctx.runtime.logs(r.container, Math.min(200, Number(i.tail) || 60));
            return { lines: (await ctx.variables.hide(d.id, lines.join('\n'))).split('\n') };
        },
    },
    {
        name: 'release.restart',
        description: 'Restarts the release container and probes it afterwards.',
        input: {},
        needsDeployment: true,
        run: async (_i, ctx, d) => {
            const r = d.release as ReleaseState | null;
            if (!r) return { error: 'This deployment has not been released' };
            await ctx.runtime.restart(r.container);
            await new Promise((res) => setTimeout(res, 3000));
            return { restarted: true, probe: await ctx.runtime.probe(r.port) };
        },
    },
    {
        name: 'incidents.list',
        description: 'Lists the latest incidents for the deployment (or for the user when there is no deployment).',
        input: {},
        needsDeployment: false,
        run: async (_i, ctx, d) =>
            ctx.prisma.incident.findMany({
                where: { userId: ctx.userId, ...(d ? { deployId: d.deployId } : {}) },
                orderBy: { createdAt: 'desc' },
                take: 10,
                select: { title: true, severity: true, status: true, source: true, resolution: true, actions: true, createdAt: true },
            }),
    },
];

export function toolByName(name: string): ToolSpec | undefined {
    return TOOLS.find((t) => t.name === name);
}

export function describeTools(names: string[]): string {
    return TOOLS.filter((t) => names.includes(t.name))
        .map((t) => {
            const params = Object.entries(t.input);
            return `- ${t.name}: ${t.description}${params.length ? ` Input: {${params.map(([k, v]) => `"${k}": ${v}`).join(', ')}}` : ' Input: {}'}`;
        })
        .join('\n');
}
