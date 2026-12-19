import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { assertPublicHttpsUrl, UnsafeUrlError } from '../common/safe-url';
import { EmailService } from '../email/email.service';
import { PrismaService } from '../prisma/prisma.service';

export const CHANNEL_TYPES = ['slack', 'webhook', 'email', 'pagerduty'] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

/** Events a channel can subscribe to; each is emitted by the pipeline or the release watcher. */
export const CHANNEL_EVENTS = ['incident.created', 'incident.resolved', 'deploy.failed', 'deploy.success', 'deploy.approval'] as const;

interface Message {
    event: string;
    title: string;
    text: string;
    severity?: string;
    deployId?: string;
    incidentId?: string;
    resolved?: boolean;
}

interface Channel {
    id: string;
    userId: string;
    name: string;
    type: ChannelType;
    config: Record<string, string>;
    enabledOn: string[];
    enabled: boolean;
}

const TIMEOUT_MS = 10_000;
// the domain is dot-separated labels without dots of their own, so the pattern matches one way only (no backtracking)
const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

@Injectable()
export class NotificationsService {
    private readonly logger = new Logger(NotificationsService.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly email: EmailService,
    ) {}

    async listChannels(userId: string) {
        const rows = await this.prisma.notificationChannel.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } });
        return rows.map((r) => this.redact(this.parse(r)));
    }

    async createChannel(userId: string, body: { name?: string; type?: string; config?: Record<string, unknown>; enabledOn?: unknown }) {
        const type = String(body?.type ?? '') as ChannelType;
        if (!CHANNEL_TYPES.includes(type)) throw new BadRequestException(`Type must be one of ${CHANNEL_TYPES.join(', ')}`);
        const name =
            String(body?.name ?? '')
                .trim()
                .slice(0, 80) || type;
        const config = await this.validConfig(type, body?.config ?? {});
        const enabledOn = this.validEvents(body?.enabledOn ?? ['incident.created', 'incident.resolved', 'deploy.failed', 'deploy.approval']);
        const row = await this.prisma.notificationChannel.create({
            data: { userId, name, type, config: JSON.stringify(config), enabledOn: JSON.stringify(enabledOn), enabled: true },
        });
        return this.redact(this.parse(row));
    }

    /** Only the name, the events and the on/off switch can change; to change the destination, add a new channel. */
    async updateChannel(userId: string, id: string, patch: { name?: unknown; enabled?: unknown; enabledOn?: unknown }) {
        await this.own(userId, id);
        const data: Record<string, unknown> = {};
        if (patch?.name !== undefined) data.name = (typeof patch.name === 'string' ? patch.name : '').trim().slice(0, 80) || 'channel';
        if (patch?.enabled !== undefined) data.enabled = Boolean(patch.enabled);
        if (patch?.enabledOn !== undefined) data.enabledOn = JSON.stringify(this.validEvents(patch.enabledOn));
        const row = await this.prisma.notificationChannel.update({ where: { id }, data });
        return this.redact(this.parse(row));
    }

    async deleteChannel(userId: string, id: string) {
        await this.own(userId, id);
        await this.prisma.notificationChannel.delete({ where: { id } });
        return { ok: true };
    }

    async testChannel(userId: string, id: string): Promise<{ ok: boolean; message: string }> {
        const ch = this.parse(await this.own(userId, id));
        try {
            await this.dispatch(ch, { event: 'test', title: 'Test from Orbitron', text: `Channel "${ch.name}" can receive Orbitron notifications.` });
            return { ok: true, message: 'Sent' };
        } catch (e: any) {
            return { ok: false, message: e?.message ?? 'Sending failed' };
        }
    }

    @OnEvent('incident.created')
    onIncidentCreated(p: { userId: string; incidentId: string; title: string; severity: string; deployId?: string }) {
        return this.fanOut(p.userId, {
            event: 'incident.created',
            title: p.title,
            text: `Incident opened (${p.severity}): ${p.title}`,
            severity: p.severity,
            incidentId: p.incidentId,
            deployId: p.deployId,
        });
    }

    @OnEvent('incident.resolved')
    onIncidentResolved(p: { userId: string; incidentId: string; title: string; severity: string; resolution?: string; deployId?: string }) {
        return this.fanOut(p.userId, {
            event: 'incident.resolved',
            title: p.title,
            text: `Incident resolved: ${p.title}${p.resolution ? `. ${p.resolution}` : ''}`,
            severity: p.severity,
            incidentId: p.incidentId,
            deployId: p.deployId,
            resolved: true,
        });
    }

    @OnEvent('deploy.failed')
    onDeployFailed(p: { userId: string; deployId: string; projectName: string; stage?: string; reason?: string }) {
        return this.fanOut(p.userId, {
            event: 'deploy.failed',
            title: `${p.projectName} failed`,
            text: `Deployment ${p.deployId} of ${p.projectName} failed${p.stage ? ` at ${p.stage}` : ''}${p.reason ? `: ${p.reason}` : ''}`,
            deployId: p.deployId,
            severity: 'high',
        });
    }

    @OnEvent('deploy.success')
    onDeploySuccess(p: { userId: string; deployId: string; projectName: string }) {
        return this.fanOut(p.userId, {
            event: 'deploy.success',
            title: `${p.projectName} deployed`,
            text: `Deployment ${p.deployId} of ${p.projectName} finished and the release answers.`,
            deployId: p.deployId,
        });
    }

    @OnEvent('deploy.approval')
    onDeployApproval(p: { userId: string; deployId: string; projectName: string; monthlyUsd?: number }) {
        return this.fanOut(p.userId, {
            event: 'deploy.approval',
            title: `${p.projectName} waits for approval`,
            text: `Production deployment ${p.deployId} of ${p.projectName} passed its scans${p.monthlyUsd ? ` and is priced at $${p.monthlyUsd.toFixed(2)} a month` : ''}. It waits for approval.`,
            deployId: p.deployId,
        });
    }

    private async fanOut(userId: string, m: Message) {
        const rows = await this.prisma.notificationChannel.findMany({ where: { userId, enabled: true } });
        for (const ch of rows.map((r) => this.parse(r)).filter((c) => c.enabledOn.includes(m.event))) {
            try {
                await this.dispatch(ch, m);
            } catch (e: any) {
                this.logger.warn(`notification ${m.event} via ${ch.type} channel ${ch.id} failed: ${e?.message ?? e}`);
            }
        }
    }

    private async dispatch(ch: Channel, m: Message) {
        switch (ch.type) {
            case 'slack':
                return this.post(ch.config.webhookUrl, { text: m.text });
            case 'webhook':
                return this.post(ch.config.webhookUrl, {
                    event: m.event,
                    title: m.title,
                    text: m.text,
                    severity: m.severity ?? null,
                    deployId: m.deployId ?? null,
                    incidentId: m.incidentId ?? null,
                    at: new Date().toISOString(),
                });
            case 'pagerduty':
                return this.post('https://events.pagerduty.com/v2/enqueue', {
                    routing_key: ch.config.routingKey,
                    event_action: m.resolved ? 'resolve' : 'trigger',
                    // the same key on trigger and resolve lets PagerDuty close the alert it opened
                    dedup_key: m.incidentId ? `orbitron-${m.incidentId}` : m.deployId ? `orbitron-${m.deployId}-${m.event}` : undefined,
                    payload: {
                        summary: m.text.slice(0, 1000),
                        severity: pagerdutySeverity(m.severity),
                        source: 'orbitron',
                        timestamp: new Date().toISOString(),
                    },
                });
            case 'email':
                await this.email.send(ch.config.email, `[Orbitron] ${m.title}`, [m.text]);
                return;
        }
    }

    private async post(url: string, body: unknown) {
        try {
            await assertPublicHttpsUrl(url);
        } catch (e: any) {
            throw new Error(`refused to send: ${e.message}`, { cause: e });
        }
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'User-Agent': 'Orbitron-Notifications' },
            body: JSON.stringify(body),
            redirect: 'manual',
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
    }

    private async validConfig(type: ChannelType, raw: Record<string, unknown>): Promise<Record<string, string>> {
        const check = async (url: unknown) => {
            if (typeof url !== 'string' || !url.trim()) throw new BadRequestException('Enter the webhook address');
            try {
                return (await assertPublicHttpsUrl(url.trim())).toString();
            } catch (e) {
                throw new BadRequestException(e instanceof UnsafeUrlError ? e.message : 'Invalid address');
            }
        };
        if (type === 'slack') {
            const given = typeof raw.webhookUrl === 'string' ? raw.webhookUrl.trim() : '';
            if (!/^https:\/\/hooks\.slack\.com\//.test(given)) throw new BadRequestException('A Slack incoming webhook starts with https://hooks.slack.com/');
            return { webhookUrl: await check(given) };
        }
        if (type === 'webhook') return { webhookUrl: await check(raw.webhookUrl) };
        if (type === 'pagerduty') {
            const key = (typeof raw.routingKey === 'string' ? raw.routingKey : '').trim();
            if (!/^[A-Za-z0-9]{20,64}$/.test(key)) throw new BadRequestException('A PagerDuty integration key is 32 letters and digits');
            return { routingKey: key };
        }
        const email = (typeof raw.email === 'string' ? raw.email : '').trim();
        if (email.length > 254 || !EMAIL.test(email)) throw new BadRequestException('Enter a valid email address');
        return { email };
    }

    private validEvents(raw: unknown): string[] {
        const list = Array.isArray(raw) ? raw.map(String) : [];
        const bad = list.filter((e) => !(CHANNEL_EVENTS as readonly string[]).includes(e));
        if (bad.length) throw new BadRequestException(`Unknown events: ${bad.join(', ')}. Use ${CHANNEL_EVENTS.join(', ')}`);
        return [...new Set(list)];
    }

    private async own(userId: string, id: string) {
        const row = await this.prisma.notificationChannel.findFirst({ where: { id, userId } });
        if (!row) throw new NotFoundException('Channel not found');
        return row;
    }

    private parse(row: {
        id: string;
        userId: string;
        name: string;
        type: string;
        config: string;
        enabledOn: string;
        enabled: boolean;
        createdAt?: Date;
    }): Channel & { createdAt?: Date } {
        const json = (s: string, fallback: any) => {
            try {
                return JSON.parse(s);
            } catch {
                return fallback;
            }
        };
        return { ...row, type: row.type as ChannelType, config: json(row.config || '{}', {}), enabledOn: json(row.enabledOn || '[]', []) };
    }

    /** The destination is shown masked: a webhook URL or routing key is a secret of its own. */
    private redact(ch: Channel & { createdAt?: Date }) {
        const c = ch.config;
        const target =
            ch.type === 'email'
                ? c.email
                : ch.type === 'pagerduty'
                  ? `key ending ${String(c.routingKey ?? '').slice(-4)}`
                  : (() => {
                        try {
                            return `${new URL(c.webhookUrl).hostname}/…`;
                        } catch {
                            return 'invalid address';
                        }
                    })();
        return { id: ch.id, name: ch.name, type: ch.type, target, enabledOn: ch.enabledOn, enabled: ch.enabled, createdAt: ch.createdAt };
    }
}

function pagerdutySeverity(s?: string): 'critical' | 'error' | 'warning' | 'info' {
    if (s === 'critical') return 'critical';
    if (s === 'high') return 'error';
    if (s === 'low') return 'info';
    return 'warning';
}
