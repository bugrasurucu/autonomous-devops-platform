import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { monthStart } from './common/plans';
import type { ReleaseState } from './pipeline/types';
import { PrismaService } from './prisma/prisma.service';

const COLORS: Record<string, string> = { success: '#68b88a', error: '#e06c5e', warning: '#d4a24a', info: '#8a94a3' };

/** Dashboard numbers, all counted from stored records. */
@Injectable()
export class StatsService {
    constructor(private readonly prisma: PrismaService) {}

    /** Every activity.new event becomes a stored activity (the single writer). */
    @OnEvent('activity.new')
    async handleNewActivity(payload: { userId: string; text: string; type?: string; deployId?: string; agentId?: string }) {
        if (!payload?.userId || !payload?.text) return;
        const type = payload.type || 'info';
        await this.prisma.activity
            .create({
                data: {
                    userId: payload.userId,
                    text: payload.text.slice(0, 500),
                    type,
                    color: COLORS[type] ?? COLORS.info,
                    deployId: payload.deployId ?? null,
                    agentId: payload.agentId ?? null,
                },
            })
            .catch(() => undefined);
    }

    getActivities(userId: string, limit = 30) {
        return this.prisma.activity.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: Math.min(Math.max(limit, 1), 200) });
    }

    async getStats(userId: string) {
        const [byStatus, monthCount, releases, incidents, monthly] = await Promise.all([
            this.prisma.deployment.groupBy({ by: ['status'], where: { userId }, _count: true }),
            this.prisma.deployment.count({ where: { userId, createdAt: { gte: monthStart() } } }),
            this.prisma.deployment.findMany({ where: { userId }, select: { release: true, cost: true, status: true } }),
            this.prisma.incident.groupBy({ by: ['status'], where: { userId }, _count: true }),
            this.prisma.deployment.findMany({
                where: { userId, completedAt: { not: null } },
                select: { duration: true },
                orderBy: { completedAt: 'desc' },
                take: 50,
            }),
        ]);
        const count = (s: string) => byStatus.find((b) => b.status === s)?._count ?? 0;
        const finished = count('success') + count('failed');
        const live = releases.filter((r) => (r.release as unknown as ReleaseState | null)?.status === 'healthy');
        return {
            deployments: byStatus.reduce((n, b) => n + b._count, 0),
            deploymentsThisMonth: monthCount,
            running: count('running') + count('pending'),
            awaitingApproval: count('awaiting_approval'),
            succeeded: count('success'),
            failed: count('failed'),
            /** of finished runs; null until one finishes */
            successRate: finished ? Math.round((count('success') / finished) * 100) : null,
            liveReleases: live.length,
            unhealthyReleases: releases.filter((r) => (r.release as unknown as ReleaseState | null)?.status === 'unhealthy').length,
            plannedMonthlyUsd: Math.round(releases.filter((r) => r.status === 'success').reduce((n, r) => n + (r.cost || 0), 0) * 100) / 100,
            openIncidents: incidents.filter((i) => i.status !== 'resolved').reduce((n, i) => n + i._count, 0),
            medianDurationSeconds: median(monthly.map((m) => m.duration).filter((x) => x > 0)),
        };
    }
}

function median(xs: number[]): number | null {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}
