import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { IncidentsService } from '../incidents.service';
import { queryInstant } from './prometheus.client';
import { buildRules, SignalRule, SignalTracker } from './signal-rules';

/**
 * Turns real Prometheus metrics into incidents. Off unless SIGNALS_ENABLED=true.
 * Incidents are opened for the platform operator (first ADMIN_EMAILS user), since these are
 * platform-level signals rather than a tenant's workload.
 */
@Injectable()
export class SignalWatcherService implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(SignalWatcherService.name);
    private timer?: NodeJS.Timeout;
    private readonly tracker = new SignalTracker();
    private rules: SignalRule[] = [];
    private running = false;

    constructor(
        private readonly incidents: IncidentsService,
        private readonly prisma: PrismaService,
    ) {}

    onModuleInit() {
        if (process.env.SIGNALS_ENABLED !== 'true') return;
        this.rules = buildRules();
        const every = Math.max(5, Number(process.env.SIGNAL_INTERVAL_S) || 30) * 1000;
        this.timer = setInterval(() => void this.tick(), every);
        this.timer.unref?.();
        this.logger.log(`Signal watcher on: ${this.rules.length} rules every ${every / 1000}s via ${this.baseUrl()}`);
    }

    onModuleDestroy() {
        if (this.timer) clearInterval(this.timer);
    }

    private baseUrl() {
        return process.env.PROMETHEUS_URL || 'http://localhost:9090';
    }

    private async operatorId(): Promise<string | null> {
        const emails = (process.env.ADMIN_EMAILS ?? '')
            .split(',')
            .map((e) => e.trim().toLowerCase())
            .filter(Boolean);
        if (emails.length === 0) return null;
        const user = await this.prisma.user.findFirst({ where: { email: { in: emails } }, select: { id: true } });
        return user?.id ?? null;
    }

    /** One evaluation pass. Public so it can be driven directly (tests, manual trigger). */
    async tick(fetchImpl: typeof fetch = fetch): Promise<Array<{ rule: string; decision: string; value: number | null }>> {
        if (this.running) return [];
        this.running = true;
        const results: Array<{ rule: string; decision: string; value: number | null }> = [];
        try {
            for (const rule of this.rules.length ? this.rules : (this.rules = buildRules())) {
                const value = await queryInstant(this.baseUrl(), rule.query, 5000, fetchImpl);
                const decision = this.tracker.observe(rule, value);
                results.push({ rule: rule.id, decision, value });
                if (decision !== 'fire' || value === null) continue;
                const owner = await this.operatorId();
                if (!owner) {
                    this.logger.warn(`Signal "${rule.id}" breached but no ADMIN_EMAILS user exists to own the incident`);
                    continue;
                }
                await this.incidents.create(owner, { title: rule.title, description: rule.describe(value), severity: rule.severity, source: 'prometheus' });
                this.logger.warn(`Incident opened from signal "${rule.id}" (value=${value})`);
            }
        } finally {
            this.running = false;
        }
        return results;
    }
}
