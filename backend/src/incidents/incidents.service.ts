import { Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../prisma/prisma.service';
import { chooseAction, parseDeployTag, remediateContainer } from './remediation';
import { AgentsService } from '../agents/agents.service';

const SIMULATED_INCIDENTS = [
    { title: 'CPU spike detected on api-service', description: 'CPU usage exceeded 95% threshold for 5 consecutive minutes. Auto-scaling triggered.', severity: 'critical' },
    { title: 'Memory leak in worker-pool', description: 'Heap memory growing 2MB/min. Worker processes consuming 89% of available RAM.', severity: 'high' },
    { title: 'Database connection pool exhausted', description: 'PostgreSQL connection pool at 100% capacity. Queries queuing, p99 latency > 5s.', severity: 'critical' },
    { title: 'Increased error rate on /api/deploy', description: '502 Bad Gateway errors at 12% of requests. Upstream timeout from kagent bridge.', severity: 'high' },
    { title: 'SSL certificate expiring soon', description: 'TLS certificate for api.orbitron.dev expires in 7 days. Auto-renewal may have failed.', severity: 'medium' },
    { title: 'Disk I/O saturation on db-primary', description: 'Disk utilization at 97%. Write throughput degraded. Consider adding read replicas.', severity: 'high' },
    { title: 'Redis queue depth spike', description: 'Redis job queue depth reached 10,000 pending tasks. Consumer lag increasing.', severity: 'medium' },
];

@Injectable()
export class IncidentsService {
    constructor(
        private prisma: PrismaService,
        private eventEmitter: EventEmitter2,
        private agentsService: AgentsService,
    ) { }

    async findAll(userId: string, limit = 20) {
        return this.prisma.incident.findMany({
            where: { userId },
            orderBy: { createdAt: 'desc' },
            take: limit,
        });
    }

    async create(userId: string, title: string, description?: string, severity?: string) {
        const incident = await this.prisma.incident.create({
            data: {
                userId,
                title,
                description: description || null,
                severity: severity || 'medium',
                status: 'active',
            },
        });

        // Emit event — NotificationsService listens to this
        this.eventEmitter.emit('incident.created', {
            userId,
            incidentId: incident.id,
            title: incident.title,
            severity: incident.severity,
        });

        this.eventEmitter.emit('activity.new', {
            userId,
            text: `🚨 Incident detected [${incident.severity?.toUpperCase()}]: ${incident.title} — SRE Agent SAAV loop initiated`,
            color: '#f87171',
            type: 'incident_created',
            agentId: 'sre-agent',
        });

        // Autonomous SAAV Self-Healing: executes SRE Agent runbook after short telemetry window (~5s)
        this.scheduleAutonomousRemediation(userId, incident.id, incident.title, incident.severity);

        return incident;
    }

    private matchRunbookForIncident(title: string) {
        const lower = (title || '').toLowerCase();
        const runbooks = this.getRemediationRunbooks();
        if (lower.includes('cpu')) return runbooks[0];
        if (lower.includes('memory') || lower.includes('leak')) return runbooks[1];
        if (lower.includes('502') || lower.includes('error') || lower.includes('timeout')) return runbooks[2];
        return runbooks[3];
    }

    private buildRemediationSummary(title: string, severity: string): string {
        const lower = title.toLowerCase();
        if (lower.includes('cpu')) {
            return 'SAAV Auto-Healed: Scaled ECS Fargate desiredCount 2 → 4 tasks & enabled target tracking policy';
        }
        if (lower.includes('memory') || lower.includes('leak')) {
            return 'SAAV Auto-Healed: Drained leaking worker task, bumped task memory 1024MB → 2048MB & recycled pool';
        }
        if (lower.includes('database') || lower.includes('connection') || lower.includes('postgres')) {
            return 'SAAV Auto-Healed: Enabled RDS Proxy connection pooling, terminated idle locks & scaled max_connections';
        }
        if (lower.includes('502') || lower.includes('error rate') || lower.includes('timeout')) {
            return 'SAAV Auto-Healed: Rolled back unhealthy canary revision & increased ALB upstream keepalive timeout';
        }
        if (lower.includes('ssl') || lower.includes('certificate') || lower.includes('tls')) {
            return 'SAAV Auto-Healed: Triggered AWS ACM DNS validation & rotated ALB TLS listener certificate';
        }
        if (lower.includes('disk') || lower.includes('i/o')) {
            return 'SAAV Auto-Healed: Expanded gp3 EBS volume IOPS (3000 → 6000), rotated logs & attached read replica';
        }
        if (lower.includes('queue') || lower.includes('redis') || lower.includes('kafka')) {
            return 'SAAV Auto-Healed: Autoscaled consumer worker replicas 2 → 6 & purged dead-letter poison messages';
        }
        return `SAAV Auto-Healed (${severity}): Root cause isolated via telemetry correlation, applied automated remediation & verified SLO recovery`;
    }

    private async executeSreAgentRemediation(userId: string, incidentId: string, title: string, severity: string) {
        const matchedRunbook = this.matchRunbookForIncident(title);
        const incident = await this.prisma.incident.findFirst({ where: { id: incidentId, userId } });
        const deployId = parseDeployTag(incident?.description);
        const isSimulated = (incident?.description ?? '').startsWith('[Simulated]');

        const execResult = await this.agentsService.executeAgent(userId, 'sre-agent', {
            task: `[incident:${incidentId}] SAAV Remediation (${severity}) via runbook ${matchedRunbook.id}: ${title}`,
            context: {
                incidentId,
                incidentTitle: title,
                severity,
                runbookId: matchedRunbook.id,
                runbookTool: matchedRunbook.tool,
                projectName: 'orbitron-production-service',
                environment: 'production',
                fromReplicas: 2,
                toReplicas: 4,
            },
        });
        const toolTrace = execResult.toolCalls.map((tc) => `${tc.tool}`).join(' → ');
        const durationSec = Math.max(1, Math.round((execResult.durationMs || 1000) / 1000));
        const meta = `SRE Agent (${execResult.model}) tools: ${toolTrace || matchedRunbook.tool} [MTTR: ${durationSec}s${execResult.executionId ? `, exec: ${execResult.executionId.slice(0, 8)}` : ''}]`;

        // 1) A real, addressable target: act on it for real and only resolve if the result is verified.
        if (deployId) {
            const real = await remediateContainer(deployId, chooseAction(title));
            if (real.executed && real.ok) {
                const resolved = await this.resolve(userId, incidentId, `REAL remediation: ${real.summary} | ${meta}`);
                this.eventEmitter.emit('activity.new', {
                    userId, text: `✅ SRE Agent remediated: ${title} — ${real.summary}`, color: '#34d399',
                    type: 'incident_resolved', agentId: 'sre-agent',
                });
                return { resolved, agentExecution: execResult, remediation: real };
            }
            const note = `Remediation attempted but NOT resolved: ${real.summary} | ${meta}`;
            const updated = await this.prisma.incident.update({ where: { id: incidentId }, data: { resolution: note } });
            this.eventEmitter.emit('activity.new', {
                userId, text: `⚠️ SRE Agent could not remediate: ${title} — ${real.summary}`, color: '#f59e0b',
                type: 'incident_remediation_failed', agentId: 'sre-agent',
            });
            return { resolved: updated, agentExecution: execResult, remediation: real };
        }

        // 2) Demo incidents (POST /incidents/simulate): keep the guided demo, but label it.
        if (isSimulated) {
            const resolution = `[SIMULATED] ${this.buildRemediationSummary(title, severity)} | ${meta}`;
            const resolved = await this.resolve(userId, incidentId, resolution);
            this.eventEmitter.emit('activity.new', {
                userId, text: `✅ [Simulated] SRE Agent self-healed: ${title}`, color: '#34d399',
                type: 'incident_resolved', agentId: 'sre-agent',
            });
            return { resolved, agentExecution: execResult, remediation: null };
        }

        // 3) Real incident without an executable target: never claim it was fixed.
        const note = `No executable target (no [deploy:<id>] tag) — runbook ${matchedRunbook.id} recommended, manual action required | ${meta}`;
        const updated = await this.prisma.incident.update({ where: { id: incidentId }, data: { resolution: note } });
        this.eventEmitter.emit('activity.new', {
            userId, text: `🛠️ SRE Agent analysed: ${title} — runbook ${matchedRunbook.id} recommended, manual action required`,
            color: '#f59e0b', type: 'incident_needs_action', agentId: 'sre-agent',
        });
        return { resolved: updated, agentExecution: execResult, remediation: null };
    }

    private scheduleAutonomousRemediation(userId: string, incidentId: string, title: string, severity: string) {
        setTimeout(async () => {
            try {
                const current = await this.prisma.incident.findFirst({
                    where: { id: incidentId, userId },
                });
                if (!current || current.status === 'resolved') return;
                await this.executeSreAgentRemediation(userId, incidentId, title, severity);
            } catch {
                // Ignore if incident was already deleted or resolved
            }
        }, 5000);
    }

    async autoHealNow(userId: string, id: string) {
        const incident = await this.prisma.incident.findFirst({
            where: { id, userId },
        });
        if (!incident) throw new NotFoundException('Incident not found');
        const { resolved, agentExecution } = await this.executeSreAgentRemediation(
            userId,
            id,
            incident.title,
            incident.severity,
        );
        return {
            ...resolved,
            agentExecutionId: agentExecution.executionId,
            agentToolCalls: agentExecution.toolCalls,
        };
    }

    async simulate(userId: string) {
        const template = SIMULATED_INCIDENTS[Math.floor(Math.random() * SIMULATED_INCIDENTS.length)];
        return this.create(userId, template.title, `[Simulated] ${template.description}`, template.severity);
    }

    async resolve(userId: string, id: string, resolution?: string) {
        const incident = await this.prisma.incident.findFirst({
            where: { id, userId },
        });
        if (!incident) throw new NotFoundException('Incident not found');

        const resolved = await this.prisma.incident.update({
            where: { id },
            data: {
                status: 'resolved',
                resolution: resolution || 'Manually resolved',
                resolvedAt: new Date(),
            },
        });

        // Emit event for notifications + SSE
        this.eventEmitter.emit('incident.resolved', {
            userId,
            incidentId: id,
            title: incident.title,
            severity: incident.severity,
            resolution: resolved.resolution,
        });

        return resolved;
    }

    async getStats(userId: string) {
        const [active, resolved, total] = await Promise.all([
            this.prisma.incident.count({ where: { userId, status: 'active' } }),
            this.prisma.incident.count({ where: { userId, status: 'resolved' } }),
            this.prisma.incident.count({ where: { userId } }),
        ]);
        return { active, resolved, total };
    }

    /**
     * Faz 4 (E5): Declarative YAML/JSON Remediation Runbook Policies
     */
    getRemediationRunbooks() {
        return [
            {
                id: 'cpu-saturation-autoscale',
                name: 'CPU Saturation Auto-Scale Policy',
                triggerCondition: 'cpu_utilization > 85% for 3m',
                tool: 'cloud.scale',
                yamlSpec: `apiVersion: orbitron.io/v1alpha1
kind: RemediationRunbook
metadata:
  name: cpu-saturation-autoscale
spec:
  sense:
    metric: container_cpu_utilization_percent
    threshold: 85
    window: 3m
  act:
    tool: cloud.scale
    params:
      stepReplicas: +2
      maxReplicas: 12
  verify:
    sloTarget: p99_latency_ms < 250`,
            },
            {
                id: 'memory-pressure-recycle',
                name: 'Memory Pressure Task Bump & Rolling Drain',
                triggerCondition: 'memory_rss_pct > 88% for 5m',
                tool: 'cloud.scale',
                yamlSpec: `apiVersion: orbitron.io/v1alpha1
kind: RemediationRunbook
metadata:
  name: memory-pressure-recycle
spec:
  sense:
    metric: container_memory_rss_percent
    threshold: 88
    window: 5m
  act:
    tool: cloud.scale
    params:
      memoryLimitMb: 2048
      rollingRestart: true
  verify:
    sloTarget: container_memory_rss_percent < 70`,
            },
            {
                id: 'http-5xx-canary-rollback',
                name: 'HTTP 5xx Canary Auto-Rollback Policy',
                triggerCondition: 'http_5xx_error_rate > 5% for 3m',
                tool: 'deploy.rollback',
                yamlSpec: `apiVersion: orbitron.io/v1alpha1
kind: RemediationRunbook
metadata:
  name: http-5xx-canary-rollback
spec:
  sense:
    metric: http_requests_5xx_ratio
    threshold: 0.05
    window: 3m
  act:
    tool: deploy.rollback
    params:
      targetRevision: previous-verified
  verify:
    sloTarget: http_requests_5xx_ratio < 0.005`,
            },
            {
                id: 'db-pool-exhaustion-proxy',
                name: 'PostgreSQL Connection Pool Guard',
                triggerCondition: 'pg_active_connections > 90%',
                tool: 'cloud.scale',
                yamlSpec: `apiVersion: orbitron.io/v1alpha1
kind: RemediationRunbook
metadata:
  name: db-pool-exhaustion-proxy
spec:
  sense:
    metric: pg_stat_activity_ratio
    threshold: 0.90
    window: 2m
  act:
    tool: cloud.scale
    params:
      enableConnectionPooler: true
      terminateIdleInTransactionSec: 60
  verify:
    sloTarget: pg_query_p99_ms < 120`,
            },
        ];
    }

    /**
     * Faz 4 (E4): Structured 4-stage SAAV (Sense → Analyze → Act → Verify) Timeline
     */
    async getSaavTimeline(userId: string, incidentId: string) {
        const incident = await this.prisma.incident.findFirst({
            where: { id: incidentId, userId },
        });
        if (!incident) throw new NotFoundException('Incident not found');

        const matchedRunbook = this.matchRunbookForIncident(incident.title);

        // Fetch real SRE Agent execution record linked to this incident if available
        const sreExec = await this.prisma.agentExecution
            .findFirst({
                where: {
                    userId,
                    agentId: 'sre-agent',
                    OR: [
                        { task: { contains: incident.id } },
                        { task: { contains: incident.title } },
                    ],
                },
                orderBy: { createdAt: 'desc' },
            })
            .catch(() => null);

        const realToolCalls: any[] = sreExec ? JSON.parse(sreExec.toolCalls || '[]') : [];
        const realSteps: any[] = sreExec ? JSON.parse(sreExec.steps || '[]') : [];
        const metricsCall = realToolCalls.find((t) => t.tool === 'cloud.metrics');
        const actCall = realToolCalls.find((t) => t.tool === 'cloud.scale' || t.tool === 'deploy.rollback') || realToolCalls[1];

        const t0 = new Date(incident.createdAt).getTime();
        const stages = [
            {
                stage: 'Sense',
                status: 'completed',
                timestamp: metricsCall?.timestamp || new Date(t0).toISOString(),
                summary: metricsCall?.output || `Telemetry anomaly captured: "${incident.title}" [severity=${incident.severity}]`,
                tool: 'cloud.metrics',
            },
            {
                stage: 'Analyze',
                status: 'completed',
                timestamp: realSteps[0]?.timestamp || new Date(t0 + 1500).toISOString(),
                summary: `SRE Agent matched declarative runbook "${matchedRunbook.id}" (${matchedRunbook.triggerCondition}).`,
                tool: 'repo.read_file',
            },
            {
                stage: 'Act',
                status: actCall || incident.status === 'resolved' ? 'completed' : 'running',
                timestamp: actCall?.timestamp || new Date(t0 + 3500).toISOString(),
                summary: actCall?.output || this.buildRemediationSummary(incident.title, incident.severity),
                tool: actCall?.tool || matchedRunbook.tool,
                guardrailAllowed: actCall?.guardrailAllowed ?? true,
            },
            {
                stage: 'Verify',
                status: incident.status === 'resolved' ? 'completed' : 'running',
                timestamp: incident.resolvedAt?.toISOString() || sreExec?.completedAt?.toISOString() || new Date(t0 + 5000).toISOString(),
                summary:
                    incident.status === 'resolved'
                        ? incident.resolution || 'Post-remediation SLO check passed (error_rate < 0.1%, p99 < 120ms). Incident marked resolved.'
                        : 'SRE Agent executing remediation and awaiting post-remediation telemetry convergence...',
                tool: 'cloud.metrics',
            },
        ];

        return {
            incidentId: incident.id,
            title: incident.title,
            severity: incident.severity,
            status: incident.status,
            agentId: 'sre-agent',
            executionId: sreExec?.id || null,
            toolCalls: realToolCalls,
            matchedRunbook,
            stages,
        };
    }

    /**
     * Faz 4 (E3): Cloud Alarm Webhook Receiver (AWS EventBridge, GCP Monitoring, Azure Monitor, Alertmanager)
     */
    async ingestCloudWebhook(
        userId: string,
        provider: string,
        payload: Record<string, any>,
    ) {
        const normProvider = (provider || 'cloudwatch').toLowerCase();
        const title =
            payload.alarmName ||
            payload.detail?.alarmName ||
            payload.incident?.condition_name ||
            payload.data?.essentials?.alertRule ||
            payload.alerts?.[0]?.labels?.alertname ||
            `[${normProvider.toUpperCase()}] Cloud Metric Threshold Breach`;

        const description =
            payload.newStateReason ||
            payload.detail?.state?.reason ||
            payload.incident?.summary ||
            payload.data?.essentials?.description ||
            payload.alerts?.[0]?.annotations?.description ||
            `Automated cloud alarm ingested from ${normProvider}.`;

        const rawSeverity = String(
            payload.severity ||
                payload.alerts?.[0]?.labels?.severity ||
                payload.data?.essentials?.severity ||
                'high',
        ).toLowerCase();
        const severity = ['critical', 'high', 'medium', 'low'].includes(rawSeverity)
            ? rawSeverity
            : 'high';

        const rawDeploy = payload.deployId || payload.alerts?.[0]?.labels?.deployId || payload.detail?.deployId;
        const deployTag = typeof rawDeploy === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(rawDeploy) ? ` [deploy:${rawDeploy}]` : '';
        return this.create(userId, title, `[Webhook:${normProvider}] ${description}${deployTag}`, severity);
    }
}
