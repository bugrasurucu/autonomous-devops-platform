import { Injectable, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AgentTaskType } from '../generated/prisma/client';
import { priceOf } from '../llm/llm';
import { monthStart } from '../common/plans';

export interface TokenUsageRecord {
    inputTokens: number;
    outputTokens: number;
    model: string;
}

@Injectable()
export class TokenBudgetService {
    constructor(private prisma: PrismaService) {}

    /** USD for a call when MODEL_PRICES lists the model; 0 otherwise (the tokens are still recorded). */
    calculateCost(model: string, inputTokens: number, outputTokens: number): number {
        const p = priceOf(model);
        return p ? (inputTokens / 1e6) * p.input + (outputTokens / 1e6) * p.output : 0;
    }

    async getMonthlyUsage(orgId: string): Promise<{ tokens: number; costUsd: number }> {
        const startOfMonth = monthStart();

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
        if (tokens + estimatedTokens > org.monthlyTokenBudget) {
            throw new ForbiddenException(`Monthly token quota exceeded (${tokens}/${org.monthlyTokenBudget}). Upgrade your plan.`);
        }
    }

    async recordUsage(orgId: string, agentId: string, taskType: AgentTaskType, usage: TokenUsageRecord, executionId?: string) {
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
        const startOfMonth = monthStart();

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
            monthlyBudgetTokens: org?.monthlyTokenBudget ?? 250000,
            usedTokens: tokens,
            costUsd,
            byModel,
            byAgent,
            timeline: buckets,
        };
    }
}
