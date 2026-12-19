import { Injectable } from '@nestjs/common';
import { monthStart } from '../common/plans';
import type { CostReport } from '../pipeline/cost';
import { compareProviders } from '../pipeline/cost';
import { getLiveAwsRates } from '../pricing/aws-pricing';
import { getLiveAzureRates } from '../pricing/azure-pricing';
import { gcpPricingStatus } from '../pricing/gcp-pricing';
import { liveEnabled } from '../pricing/live-pricing';
import { PrismaService } from '../prisma/prisma.service';
import { TenantsService } from '../tenants/tenants.service';

/** Cost view built from the cost reports the pipeline stored and the token usage the agents recorded. */
@Injectable()
export class FinopsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly tenants: TenantsService,
    ) {}

    async overview(userId: string) {
        const rows = await this.prisma.deployment.findMany({
            where: { userId },
            orderBy: { createdAt: 'desc' },
            select: {
                deployId: true,
                projectName: true,
                provider: true,
                region: true,
                environment: true,
                status: true,
                budget: true,
                costReport: true,
                createdAt: true,
            },
        });
        const deployments = rows
            .filter((r) => r.costReport)
            .map((r) => {
                const c = r.costReport as unknown as CostReport;
                return {
                    deployId: r.deployId,
                    projectName: r.projectName,
                    provider: r.provider,
                    region: r.region,
                    environment: r.environment,
                    status: r.status,
                    budget: r.budget,
                    monthlyUsd: c.monthlyUsd,
                    withinBudget: c.withinBudget,
                    liveLines: c.lines.filter((l) => l.source === 'live').length,
                    lines: c.lines,
                    excluded: c.excluded,
                    pricedAt: c.generatedAt,
                };
            });
        const active = deployments.filter((d) => d.status === 'success');
        const byProvider = ['aws', 'gcp', 'azure', 'kubernetes']
            .map((p) => {
                const ds = active.filter((d) => d.provider === p);
                return { provider: p, deployments: ds.length, monthlyUsd: round(ds.reduce((n, d) => n + d.monthlyUsd, 0)) };
            })
            .filter((p) => p.deployments > 0);

        const org = await this.tenants.getOrCreateOrgForUser(userId);
        const tokens = await this.prisma.tokenUsage.aggregate({
            where: { orgId: org.id, createdAt: { gte: monthStart() } },
            _sum: { inputTokens: true, outputTokens: true, costUsd: true },
        });
        const aws = getLiveAwsRates();
        const azure = getLiveAzureRates();
        return {
            plannedMonthlyUsd: round(active.reduce((n, d) => n + d.monthlyUsd, 0)),
            overBudget: deployments.filter((d) => d.withinBudget === false).length,
            byProvider,
            deployments,
            pricing: {
                aws: { enabled: liveEnabled('aws'), live: Boolean(aws), region: aws?.region ?? null, fetchedAt: aws?.fetchedAt ?? null },
                azure: { enabled: liveEnabled('azure'), live: Boolean(azure), region: azure?.region ?? null, fetchedAt: azure?.fetchedAt ?? null },
                gcp: gcpPricingStatus(),
            },
            agents: {
                tokens: (tokens._sum.inputTokens ?? 0) + (tokens._sum.outputTokens ?? 0),
                costUsd: round(tokens._sum.costUsd ?? 0),
                budgetTokens: org.monthlyTokenBudget,
            },
        };
    }

    compare(environment = 'production', postgres = false) {
        return compareProviders(environment, postgres);
    }
}

function round(n: number) {
    return Math.round(n * 100) / 100;
}
