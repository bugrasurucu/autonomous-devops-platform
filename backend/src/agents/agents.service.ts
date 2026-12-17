import { Injectable, NotFoundException } from '@nestjs/common';
import { monthStart } from '../common/plans';
import { MODEL_CATALOG, providerOf } from '../llm/llm';
import { LlmService } from '../llm/llm.service';
import { PrismaService } from '../prisma/prisma.service';
import { TenantsService } from '../tenants/tenants.service';
import { AGENTS, agentById } from './definitions';
import { TOOLS } from './tools';

const parse = <T>(text: string | null | undefined, fallback: T): T => {
    try {
        return text ? (JSON.parse(text) as T) : fallback;
    } catch {
        return fallback;
    }
};

/** Read side of the agents: who they are, which model each uses, what they ran and what it cost. */
@Injectable()
export class AgentsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly llm: LlmService,
        private readonly tenants: TenantsService,
    ) {}

    async list(userId: string) {
        const org = await this.tenants.getOrCreateOrgForUser(userId);
        const [configs, usage, runs, keys] = await Promise.all([
            this.prisma.agentConfig.findMany({ where: { userId } }),
            this.prisma.tokenUsage.groupBy({
                by: ['agentId'],
                where: { orgId: org.id, createdAt: { gte: monthStart() } },
                _sum: { inputTokens: true, outputTokens: true, costUsd: true },
                _count: true,
            }),
            this.prisma.agentExecution.groupBy({ by: ['agentId', 'status'], where: { userId }, _count: true }),
            this.llm.keysFor(userId),
        ]);
        return Promise.all(
            AGENTS.map(async (a) => {
                const cfg = configs.find((c) => c.agentId === a.id);
                const u = usage.find((x) => x.agentId === a.id);
                const { model } = await this.llm.modelFor(userId, a.id);
                const last = await this.prisma.agentExecution.findFirst({
                    where: { userId, agentId: a.id },
                    orderBy: { createdAt: 'desc' },
                    select: { id: true, task: true, status: true, createdAt: true },
                });
                return {
                    id: a.id,
                    name: a.name,
                    duty: a.duty,
                    stages: a.stages,
                    tools: a.tools,
                    enabled: cfg?.enabled ?? true,
                    configuredModel: cfg?.model || null,
                    model,
                    provider: model ? providerOf(model) : null,
                    customPrompt: cfg?.customPrompt ?? null,
                    month: {
                        calls: u?._count ?? 0,
                        inputTokens: u?._sum.inputTokens ?? 0,
                        outputTokens: u?._sum.outputTokens ?? 0,
                        costUsd: u?._sum.costUsd ?? 0,
                    },
                    runs: {
                        completed: runs.find((r) => r.agentId === a.id && r.status === 'completed')?._count ?? 0,
                        failed: runs.find((r) => r.agentId === a.id && r.status === 'failed')?._count ?? 0,
                    },
                    lastRun: last,
                    keys: { gemini: Boolean(keys.gemini), anthropic: Boolean(keys.anthropic), openai: Boolean(keys.openai), ollama: Boolean(keys.ollamaUrl) },
                };
            }),
        );
    }

    async get(userId: string, agentId: string) {
        if (!agentById(agentId)) throw new NotFoundException('Agent not found');
        return (await this.list(userId)).find((a) => a.id === agentId);
    }

    tools() {
        return TOOLS.map((t) => ({
            name: t.name,
            description: t.description,
            input: t.input,
            needsDeployment: t.needsDeployment,
            agents: AGENTS.filter((a) => a.tools.includes(t.name)).map((a) => a.id),
        }));
    }

    models() {
        return MODEL_CATALOG;
    }

    async executions(userId: string, agentId?: string, limit = 20) {
        const rows = await this.prisma.agentExecution.findMany({
            where: { userId, ...(agentId ? { agentId } : {}) },
            orderBy: { createdAt: 'desc' },
            take: Math.min(Math.max(limit, 1), 100),
        });
        return rows.map((r) => ({ ...r, steps: parse(r.steps, []), toolCalls: parse(r.toolCalls, []) }));
    }

    async execution(userId: string, id: string) {
        const r = await this.prisma.agentExecution.findFirst({ where: { id, userId } });
        if (!r) throw new NotFoundException('Execution not found');
        return { ...r, steps: parse(r.steps, []), toolCalls: parse(r.toolCalls, []) };
    }
}
