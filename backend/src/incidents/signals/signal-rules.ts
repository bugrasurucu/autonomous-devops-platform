export interface SignalRule {
    id: string;
    /** PromQL instant query that returns a single scalar-like vector */
    query: string;
    comparator: '>' | '<' | '==';
    threshold: number;
    /** consecutive breaching evaluations required before an incident opens */
    consecutive: number;
    severity: 'critical' | 'high' | 'medium' | 'low';
    /** Title keywords matter: the SAAV runbook matcher keys on cpu / memory / timeout / error. */
    title: string;
    describe: (value: number) => string;
}

function num(raw: string | undefined, fallback: number): number {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Rules over metrics the backend really exports (prom-client defaults + Prometheus `up`). */
export function buildRules(env: NodeJS.ProcessEnv = process.env): SignalRule[] {
    const job = env.PROMETHEUS_JOB || 'orbitron-backend';
    const cpu = num(env.SIGNAL_CPU_PCT, 85);
    const rssMb = num(env.SIGNAL_RSS_MB, 1024);
    const lag = num(env.SIGNAL_EVENTLOOP_LAG_S, 0.5);
    const consecutive = Math.round(num(env.SIGNAL_CONSECUTIVE, 3));
    return [
        {
            id: 'target-down',
            query: `up{job="${job}"}`,
            comparator: '==',
            threshold: 0,
            consecutive: 2,
            severity: 'critical',
            title: 'Backend target down — health scrape failing (timeout)',
            describe: () => `Prometheus cannot scrape job "${job}" (up == 0).`,
        },
        {
            id: 'cpu',
            query: `rate(process_cpu_seconds_total{job="${job}"}[1m]) * 100`,
            comparator: '>',
            threshold: cpu,
            consecutive,
            severity: 'high',
            title: 'High CPU utilization on backend',
            describe: (v) => `Process CPU at ${v.toFixed(1)}% (threshold ${cpu}%) for ${consecutive} consecutive checks.`,
        },
        {
            id: 'memory',
            query: `process_resident_memory_bytes{job="${job}"} / 1024 / 1024`,
            comparator: '>',
            threshold: rssMb,
            consecutive,
            severity: 'high',
            title: 'High memory usage — possible leak on backend',
            describe: (v) => `Resident memory ${v.toFixed(0)} MB (threshold ${rssMb} MB).`,
        },
        {
            id: 'event-loop',
            query: `nodejs_eventloop_lag_p99_seconds{job="${job}"}`,
            comparator: '>',
            threshold: lag,
            consecutive,
            severity: 'medium',
            title: 'Event loop lag causing request timeout risk',
            describe: (v) => `Event loop p99 lag ${(v * 1000).toFixed(0)} ms (threshold ${lag * 1000} ms).`,
        },
    ];
}

export function isBreach(value: number, rule: Pick<SignalRule, 'comparator' | 'threshold'>): boolean {
    if (!Number.isFinite(value)) return false;
    switch (rule.comparator) {
        case '>':
            return value > rule.threshold;
        case '<':
            return value < rule.threshold;
        default:
            return value === rule.threshold;
    }
}

export type TrackerDecision = 'ok' | 'pending' | 'fire' | 'suppressed' | 'recovered';

/** Debounce + cooldown state machine so one sustained breach opens one incident, not one per tick. */
export class SignalTracker {
    private streak = new Map<string, number>();
    private lastFired = new Map<string, number>();
    private active = new Set<string>();

    constructor(private cooldownMs = 15 * 60_000) {}

    observe(rule: SignalRule, value: number | null, now = Date.now()): TrackerDecision {
        // No data (Prometheus unreachable / metric missing) is not a breach and does not clear an active one.
        if (value === null) return this.active.has(rule.id) ? 'suppressed' : 'ok';

        if (!isBreach(value, rule)) {
            const wasActive = this.active.delete(rule.id);
            this.streak.set(rule.id, 0);
            return wasActive ? 'recovered' : 'ok';
        }
        const streak = (this.streak.get(rule.id) ?? 0) + 1;
        this.streak.set(rule.id, streak);
        if (streak < rule.consecutive) return 'pending';

        const last = this.lastFired.get(rule.id) ?? 0;
        if (this.active.has(rule.id) && now - last < this.cooldownMs) return 'suppressed';
        this.active.add(rule.id);
        this.lastFired.set(rule.id, now);
        return 'fire';
    }
}
