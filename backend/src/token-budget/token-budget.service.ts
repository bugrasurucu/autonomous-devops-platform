import { Injectable, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AgentTaskType } from '@prisma/client';

// USD per 1K tokens
const MODEL_PRICING: Record<string, { input: number; output: number }> = {
    'claude-haiku-4-5-20251001': { input: 0.0008,  output: 0.004  },
    'claude-sonnet-4-6':         { input: 0.003,   output: 0.015  },
    'claude-3.5-sonnet':         { input: 0.003,   output: 0.015  },
    'claude-3-haiku':            { input: 0.00025, output: 0.00125 },
    'gpt-4.1-mini':              { input: 0.0004,  output: 0.0016 },
    'gpt-4o':                    { input: 0.0025,  output: 0.010  },
    'gpt-4o-mini':               { input: 0.00015, output: 0.0006 },
    'gemini-2.5-flash':          { input: 0.00015, output: 0.0006 },
    'gemini-2.0-flash':          { input: 0.0001,  output: 0.0004 },
    'gemini-2.0-pro':            { input: 0.00125, output: 0.005  },
    'deepseek-r1':               { input: 0.00055, output: 0.00219 },
    'mistral-large':             { input: 0.002,   output: 0.006  },
};

// Which model to use per task type (cost optimized)
const TASK_MODEL_ROUTING: Record<AgentTaskType, string> = {
    analysis:      'claude-haiku-4-5-20251001',
    iac_generation:'claude-sonnet-4-6',
    k8s_ops:       'gpt-4.1-mini',
    cost_calc:     'claude-haiku-4-5-20251001',
    incident_rca:  'claude-sonnet-4-6',
    monitoring:    'claude-haiku-4-5-20251001',
    pipeline:      'claude-haiku-4-5-20251001',
};

export interface TokenUsageRecord {
    inputTokens: number;
    outputTokens: number;
    model: string;
}

@Injectable()
export class TokenBudgetService {
    constructor(private prisma: PrismaService) {}

    selectModel(taskType: AgentTaskType): string {
        return TASK_MODEL_ROUTING[taskType] ?? 'claude-haiku-4-5-20251001';
    }

    calculateCost(model: string, inputTokens: number, outputTokens: number): number {
        const pricing = MODEL_PRICING[model] ?? MODEL_PRICING['claude-haiku-4-5-20251001'];
        return (inputTokens / 1000) * pricing.input + (outputTokens / 1000) * pricing.output;
    }

    async getMonthlyUsage(orgId: string): Promise<{ tokens: number; costUsd: number }> {
        const startOfMonth = new Date();
        startOfMonth.setDate(1);
        startOfMonth.setHours(0, 0, 0, 0);

        const result = await this.prisma.tokenUsage.aggregate({
            where: { orgId, createdAt: { gte: startOfMonth } },
            _sum: { inputTokens: true, outputTokens: true, costUsd: true },
        });

        return {
            tokens: (result._sum.inputTokens ?? 0) + (result._sum.outputTokens ?? 0),
            costUsd: result._sum.costUsd ?? 0,
        };
    }

    async checkBudget(orgId: string, estimatedTokens: number): Promise<void> {
        const org = await this.prisma.organization.findUnique({ where: { id: orgId } });
        if (!org) throw new ForbiddenException('Organization not found');

        const { tokens } = await this.getMonthlyUsage(orgId);
        if (tokens + estimatedTokens > org.monthlyTokenBudget && process.env.NODE_ENV === 'production') {
            throw new ForbiddenException(
                `Monthly token quota exceeded (${tokens}/${org.monthlyTokenBudget}). Upgrade your plan.`,
            );
        }
    }

    /**
     * Faz 3 (D5): Automatic model downgrade when approaching or exceeding token budget.
     * Drops high-cost models (Sonnet / GPT-4o / Gemini Pro) down to economy models (Flash / Haiku)
     * when >=80% of the organization's monthly token budget is consumed.
     */
    async resolveModelWithinBudget(
        orgId: string,
        preferredModel: string,
        estimatedTokens: number,
    ): Promise<{ model: string; downgraded: boolean; usagePct: number }> {
        const org = await this.prisma.organization.findUnique({ where: { id: orgId } });
        if (!org) return { model: preferredModel, downgraded: false, usagePct: 0 };

        const { tokens } = await this.getMonthlyUsage(orgId);
        const budget = Math.max(org.monthlyTokenBudget || 50000, 1);
        const usagePct = Math.round(((tokens + estimatedTokens) / budget) * 100);

        if (tokens + estimatedTokens > budget && process.env.NODE_ENV === 'production') {
            throw new ForbiddenException(
                `Monthly token quota exceeded (${tokens}/${budget}). Upgrade your plan.`,
            );
        }

        const premiumModels = ['claude-sonnet-4-6', 'claude-3.5-sonnet', 'gpt-4o', 'gemini-2.0-pro', 'mistral-large'];
        if (usagePct >= 80 && premiumModels.includes(preferredModel)) {
            const fallbackModel = preferredModel.startsWith('gemini')
                ? 'gemini-2.0-flash'
                : preferredModel.startsWith('gpt')
                ? 'gpt-4o-mini'
                : 'claude-haiku-4-5-20251001';
            return { model: fallbackModel, downgraded: true, usagePct };
        }

        return { model: preferredModel, downgraded: false, usagePct };
    }

    async recordUsage(
        orgId: string,
        agentId: string,
        taskType: AgentTaskType,
        usage: TokenUsageRecord,
        executionId?: string,
    ) {
        const costUsd = this.calculateCost(usage.model, usage.inputTokens, usage.outputTokens);
        return this.prisma.tokenUsage.create({
            data: {
                orgId,
                agentId,
                taskType,
                model: usage.model,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                costUsd,
                executionId,
            },
        });
    }

    async getUsageBreakdown(orgId: string) {
        const startOfMonth = new Date();
        startOfMonth.setDate(1);
        startOfMonth.setHours(0, 0, 0, 0);

        const byModel = await this.prisma.tokenUsage.groupBy({
            by: ['model'],
            where: { orgId, createdAt: { gte: startOfMonth } },
            _sum: { inputTokens: true, outputTokens: true, costUsd: true },
        });

        const byAgent = await this.prisma.tokenUsage.groupBy({
            by: ['agentId'],
            where: { orgId, createdAt: { gte: startOfMonth } },
            _sum: { inputTokens: true, outputTokens: true, costUsd: true },
        });

        const org = await this.prisma.organization.findUnique({ where: { id: orgId } });
        const { tokens, costUsd } = await this.getMonthlyUsage(orgId);

        // Hourly token totals for the last 12 hours (oldest first), zero-filled so charts have a continuous axis.
        const HOURS = 12;
        const hourMs = 3_600_000;
        const endHour = Math.floor(Date.now() / hourMs) * hourMs;
        const windowStart = new Date(endHour - (HOURS - 1) * hourMs);
        const recent = await this.prisma.tokenUsage.findMany({
            where: { orgId, createdAt: { gte: windowStart } },
            select: { createdAt: true, inputTokens: true, outputTokens: true },
        });
        const buckets = Array.from({ length: HOURS }, (_, i) => ({ bucket: new Date(windowStart.getTime() + i * hourMs).toISOString(), tokens: 0 }));
        for (const row of recent) {
            const idx = Math.floor((Math.floor(row.createdAt.getTime() / hourMs) * hourMs - windowStart.getTime()) / hourMs);
            if (idx >= 0 && idx < HOURS) buckets[idx].tokens += row.inputTokens + row.outputTokens;
        }

        return {
            monthlyBudgetTokens: org?.monthlyTokenBudget ?? 50000,
            usedTokens: tokens,
            costUsd,
            byModel,
            byAgent,
            timeline: buckets,
        };
    }
}
