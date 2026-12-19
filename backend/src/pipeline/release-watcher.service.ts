import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Deployment } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { releaseUp, remediationsTotal } from './metrics';
import { healthy, ReleaseService } from './release.service';
import type { ReleaseState } from './types';

/**
 * Watches every release that should be answering. Two failed checks in a row (container not running, or no HTTP
 * answer below 500) open an incident; the incident is handled by a restart (more memory after an out-of-memory
 * kill), then by a rollback to the last healthy image. Each attempt is verified with a probe and written to the
 * incident; the incident is resolved only when the release answers again.
 */
@Injectable()
export class ReleaseWatcherService implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(ReleaseWatcherService.name);
    private timer?: NodeJS.Timeout;
    private busy = false;
    private readonly failures = new Map<string, number>();
    readonly threshold = 2;

    constructor(
        private readonly prisma: PrismaService,
        private readonly releases: ReleaseService,
        private readonly events: EventEmitter2,
    ) {}

    onModuleInit() {
        if (process.env.WATCH_RELEASES === 'off' || process.env.NODE_ENV === 'test') return;
        const every = Math.max(10, Number(process.env.WATCH_INTERVAL_S) || 30) * 1000;
        this.timer = setInterval(() => void this.tick(), every);
        this.timer.unref?.();
        this.logger.log(`Watching releases every ${every / 1000}s`);
    }

    onModuleDestroy() {
        if (this.timer) clearInterval(this.timer);
    }

    /** One pass over all releases that should be answering. Public for tests and the manual "check now". */
    async tick(): Promise<Array<{ deployId: string; ok: boolean; failures: number }>> {
        if (this.busy || this.releases.runtime().kind === 'none') return [];
        this.busy = true;
        const out: Array<{ deployId: string; ok: boolean; failures: number }> = [];
        try {
            const watched = await this.prisma.deployment.findMany({ where: { status: { in: ['success', 'failed'] } } });
            for (const d of watched) {
                const state = d.release as unknown as ReleaseState | null;
                if (!state || !['healthy', 'unhealthy'].includes(state.status) || this.releases.runtime().kind === 'none') continue;
                const ok = await this.check(d, state);
                const n = ok ? 0 : (this.failures.get(d.id) ?? 0) + 1;
                this.failures.set(d.id, n);
                out.push({ deployId: d.deployId, ok, failures: n });
                if (n >= this.threshold) {
                    this.failures.set(d.id, 0);
                    await this.handle(d, state);
                }
            }
        } catch (e: any) {
            this.logger.warn(`watch pass failed: ${e?.message ?? e}`);
        } finally {
            this.busy = false;
        }
        return out;
    }

    private async check(d: Deployment, state: ReleaseState): Promise<boolean> {
        const rt = this.releases.runtime();
        const [info, probe] = await Promise.all([rt.inspect(state.container), rt.probe(state.port)]);
        const ok = Boolean(info?.running) && healthy(probe);
        releaseUp.set({ deploy_id: d.deployId }, ok ? 1 : 0);
        const next: ReleaseState = {
            ...state,
            status: ok ? 'healthy' : state.status,
            lastProbe: { at: new Date().toISOString(), reachable: probe.reachable, status: probe.status, ms: probe.ms },
        };
        await this.prisma.deployment.update({ where: { id: d.id }, data: { release: next as any } });
        if (next.status !== state.status)
            this.events.emit('deployment.updated', { userId: d.userId, deployId: d.deployId, status: d.status, release: next.status });
        return ok;
    }

    private async handle(d: Deployment, state: ReleaseState) {
        const open = await this.prisma.incident.findFirst({ where: { deployId: d.deployId, status: { not: 'resolved' } } });
        if (open) return; // someone (or an earlier pass) is already on it
        const info = await this.releases.runtime().inspect(state.container);
        const why = !info
            ? 'the container is gone'
            : !info.running
              ? `the container stopped (exit ${info.exitCode}${info.oomKilled ? ', out of memory' : ''})`
              : 'the app stopped answering HTTP';
        const incident = await this.prisma.incident.create({
            data: {
                userId: d.userId,
                title: `${d.projectName} is not answering`,
                description: `${why}. Port ${state.port}, image ${state.image ?? 'unknown'}.`,
                severity: d.environment === 'production' ? 'critical' : 'high',
                status: 'investigating',
                deployId: d.deployId,
                source: 'watcher',
                actions: [],
            },
        });
        this.events.emit('incident.created', {
            userId: d.userId,
            incidentId: incident.id,
            title: incident.title,
            severity: incident.severity,
            deployId: d.deployId,
        });
        await this.remediate(incident.id);
    }

    /** Restart first, then roll back; resolves the incident only when the release answers again. */
    async remediate(incidentId: string) {
        const incident = await this.prisma.incident.findUniqueOrThrow({ where: { id: incidentId } });
        const d = incident.deployId ? await this.prisma.deployment.findFirst({ where: { deployId: incident.deployId, userId: incident.userId } }) : null;
        const actions: any[] = Array.isArray(incident.actions) ? [...(incident.actions as any[])] : [];
        const log = async (entry: Record<string, unknown>) => {
            actions.push({ ...entry, at: new Date().toISOString() });
            await this.prisma.incident.update({ where: { id: incidentId }, data: { actions } });
        };
        if (!d || !d.release) {
            await log({ action: 'none', executed: false, ok: null, summary: 'No release is linked to this incident; nothing to do automatically' });
            return { resolved: false, actions };
        }

        const healed = await this.releases.heal(d);
        await log({ action: healed.action ?? 'restart', executed: healed.executed, ok: healed.ok, summary: healed.summary });
        remediationsTotal.inc({ action: healed.action ?? 'restart', result: healed.ok ? 'recovered' : 'failed' });
        let resolved = healed.ok === true;
        let resolution = resolved ? `Recovered after ${healed.action === 'raise_memory' ? 'raising the memory limit' : 'a restart'}` : null;

        if (!resolved) {
            const fresh = await this.prisma.deployment.findUniqueOrThrow({ where: { id: d.id } });
            try {
                const rb = await this.releases.rollback(fresh);
                await log({ action: 'rollback', executed: true, ok: rb.ok, summary: rb.summary });
                remediationsTotal.inc({ action: 'rollback', result: rb.ok ? 'recovered' : 'failed' });
                resolved = rb.ok;
                if (rb.ok) resolution = rb.summary;
            } catch (e: any) {
                await log({ action: 'rollback', executed: false, ok: null, summary: String(e?.message ?? e) });
            }
        }

        const updated = await this.prisma.incident.update({
            where: { id: incidentId },
            data: resolved
                ? { status: 'resolved', resolution, resolvedAt: new Date() }
                : { status: 'active', resolution: 'Automatic recovery failed; needs a person' },
        });
        if (resolved)
            this.events.emit('incident.resolved', {
                userId: d.userId,
                incidentId: updated.id,
                title: updated.title,
                severity: updated.severity,
                resolution: updated.resolution,
                deployId: d.deployId,
            });
        this.events.emit('activity.new', {
            userId: d.userId,
            text: `${d.projectName}: ${resolved ? resolution : 'automatic recovery failed'}`,
            type: resolved ? 'success' : 'error',
            deployId: d.deployId,
            agentId: 'sre-agent',
        });
        return { resolved, actions };
    }
}
