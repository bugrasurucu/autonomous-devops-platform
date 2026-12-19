import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Incident } from '../generated/prisma/client';
import { ReleaseWatcherService } from '../pipeline/release-watcher.service';
import { PrismaService } from '../prisma/prisma.service';

const SEVERITIES = ['critical', 'high', 'medium', 'low'];

export interface NewIncident {
    title: string;
    description?: string;
    severity?: string;
    deployId?: string;
    source?: 'manual' | 'watcher' | 'prometheus' | 'webhook';
}

/**
 * Incidents come from the release watcher, Prometheus rules, alert webhooks or a person. Recovery is real: it
 * restarts or rolls back the linked release and records each verified attempt on the incident.
 */
@Injectable()
export class IncidentsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly events: EventEmitter2,
        private readonly watcher: ReleaseWatcherService,
    ) {}

    private emit(event: 'incident.created' | 'incident.resolved', i: Incident) {
        this.events.emit(event, { userId: i.userId, incidentId: i.id, title: i.title, severity: i.severity, resolution: i.resolution, deployId: i.deployId });
    }

    findAll(userId: string, limit = 30, status?: string) {
        return this.prisma.incident.findMany({
            where: { userId, ...(status && ['active', 'investigating', 'resolved'].includes(status) ? { status: status as any } : {}) },
            orderBy: { createdAt: 'desc' },
            take: Math.min(Math.max(limit, 1), 200),
        });
    }

    async get(userId: string, id: string) {
        const i = await this.prisma.incident.findFirst({ where: { id, userId } });
        if (!i) throw new NotFoundException('Incident not found');
        return i;
    }

    async create(userId: string, input: NewIncident) {
        const title = String(input.title ?? '')
            .trim()
            .slice(0, 200);
        if (!title) throw new BadRequestException('Title is required');
        const severity = SEVERITIES.includes(String(input.severity)) ? String(input.severity) : 'medium';
        if (input.deployId) {
            const d = await this.prisma.deployment.findFirst({ where: { deployId: input.deployId, userId }, select: { id: true } });
            if (!d) throw new BadRequestException('No such deployment');
        }
        const incident = await this.prisma.incident.create({
            data: {
                userId,
                title,
                description: String(input.description ?? '').slice(0, 4000),
                severity,
                status: 'active',
                deployId: input.deployId ?? null,
                source: input.source ?? 'manual',
                actions: [],
            },
        });
        this.emit('incident.created', incident);
        this.events.emit('activity.new', {
            userId,
            text: `Incident opened (${severity}): ${title}`,
            type: 'error',
            deployId: input.deployId,
            agentId: 'sre-agent',
        });
        return incident;
    }

    async userExists(userId: string) {
        return (await this.prisma.user.count({ where: { id: userId } })) > 0;
    }

    async resolve(userId: string, id: string, resolution?: string) {
        await this.get(userId, id);
        const resolved = await this.prisma.incident.update({
            where: { id },
            data: { status: 'resolved', resolution: String(resolution ?? '').slice(0, 1000) || 'Resolved by hand', resolvedAt: new Date() },
        });
        this.emit('incident.resolved', resolved);
        return resolved;
    }

    /** Restart, then roll back, the release linked to the incident; each attempt is verified with a probe. */
    async remediate(userId: string, id: string) {
        const i = await this.get(userId, id);
        if (!i.deployId) throw new BadRequestException('This incident is not linked to a deployment, so there is nothing to restart or roll back');
        if (i.status === 'resolved') throw new BadRequestException('This incident is already resolved');
        await this.prisma.incident.update({ where: { id }, data: { status: 'investigating' } });
        await this.watcher.remediate(id);
        return this.get(userId, id);
    }

    async stats(userId: string) {
        const [active, investigating, resolvedRows, total] = await Promise.all([
            this.prisma.incident.count({ where: { userId, status: 'active' } }),
            this.prisma.incident.count({ where: { userId, status: 'investigating' } }),
            this.prisma.incident.findMany({
                where: { userId, status: 'resolved', resolvedAt: { not: null } },
                select: { createdAt: true, resolvedAt: true, source: true, resolution: true },
            }),
            this.prisma.incident.count({ where: { userId } }),
        ]);
        const minutes = resolvedRows.map((r) => (r.resolvedAt.getTime() - r.createdAt.getTime()) / 60000);
        const automatic = resolvedRows.filter((r) => r.source === 'watcher' && r.resolution && !/by hand/i.test(r.resolution)).length;
        return {
            active,
            investigating,
            resolved: resolvedRows.length,
            total,
            autoResolved: automatic,
            mttrMinutes: minutes.length ? Math.round((minutes.reduce((a, b) => a + b, 0) / minutes.length) * 10) / 10 : null,
        };
    }

    /** Runs one watch pass now instead of waiting for the next interval; reports only the caller's releases. */
    async checkNow(userId: string) {
        const results = await this.watcher.tick();
        const own = new Set((await this.prisma.deployment.findMany({ where: { userId }, select: { deployId: true } })).map((d) => d.deployId));
        return results.filter((r) => own.has(r.deployId));
    }

    /**
     * Alert webhooks: Alertmanager's format, or a plain {title, description, severity, deployId}. Firing alerts open
     * incidents; a resolved alert resolves the open incident with the same title.
     */
    async ingestWebhook(userId: string, provider: string, payload: Record<string, any>) {
        const items: Array<{ title: string; description: string; severity: string; deployId?: string; resolved: boolean }> = [];
        if (Array.isArray(payload.alerts)) {
            for (const a of payload.alerts.slice(0, 50)) {
                items.push({
                    title: String(a.labels?.alertname ?? 'Alert'),
                    description: String(a.annotations?.description ?? a.annotations?.summary ?? ''),
                    severity: String(a.labels?.severity ?? 'medium'),
                    deployId: a.labels?.deploy_id ?? a.labels?.deployId,
                    resolved: a.status === 'resolved',
                });
            }
        } else if (payload.title) {
            items.push({
                title: String(payload.title),
                description: String(payload.description ?? ''),
                severity: String(payload.severity ?? 'medium'),
                deployId: payload.deployId,
                resolved: payload.status === 'resolved',
            });
        } else {
            throw new BadRequestException('Expected an Alertmanager payload or {title, description, severity, deployId}');
        }
        const out: Incident[] = [];
        for (const it of items) {
            const title = `[${provider.slice(0, 30)}] ${it.title}`.slice(0, 200);
            if (it.resolved) {
                const open = await this.prisma.incident.findFirst({ where: { userId, title, status: { not: 'resolved' } } });
                if (open) out.push(await this.resolve(userId, open.id, `Resolved by ${provider}`));
                continue;
            }
            const deployId =
                it.deployId && (await this.prisma.deployment.findFirst({ where: { deployId: String(it.deployId), userId } })) ? String(it.deployId) : undefined;
            out.push(await this.create(userId, { title, description: it.description, severity: it.severity, deployId, source: 'webhook' }));
        }
        return { received: items.length, incidents: out.map((i) => ({ id: i.id, status: i.status })) };
    }
}
