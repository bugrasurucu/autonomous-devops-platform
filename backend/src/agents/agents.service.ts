import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { KagentBridgeService, KagentStep } from '../kagent-bridge/kagent-bridge.service';
import { TokenBudgetService } from '../token-budget/token-budget.service';
import { TenantsService } from '../tenants/tenants.service';
import { decryptSecret } from '../common/crypto.util';
import {
    AGENT_TOOLS_CATALOG,
    evaluateToolGuardrail,
    executeDeterministicAgentTool,
    runMultiStackBenchmarkSuite,
} from './agent-tools.registry';

// Mirror of Prisma enum — available before `prisma generate` runs
type AgentTaskType = 'analysis' | 'iac_generation' | 'k8s_ops' | 'cost_calc' | 'incident_rca' | 'monitoring' | 'pipeline';

const BYOA_META_PREFIX = '__BYOA_META__:';

export interface ExecuteAgentOptions {
    task: string;
    context?: Record<string, any>;
    deploymentId?: string;
    onStep?: (step: KagentStep, index: number) => void;
    allowWhenDisabled?: boolean;
}

export interface ExecuteAgentResult {
    executionId: string | null;
    agentId: string;
    agentName: string;
    status: 'completed' | 'failed' | 'blocked' | 'skipped';
    model: string;
    steps: KagentStep[];
    toolCalls: any[];
    result: string;
    usage: { model: string; inputTokens: number; outputTokens: number };
    durationMs: number;
}

// ─── Agent Definitions ───────────────────────────────────────────

interface AgentDef {
    id: string;
    name: string;
    role: string;
    description: string;
    color: string;
    letter: string;
    emoji: string;
    taskType: AgentTaskType;
    capabilities: string[];
    mcpServers: string[];
    isCustom?: boolean;
    isolatedNamespace?: string;
}

const AGENT_DEFINITIONS: AgentDef[] = [
    {
        id: 'bootstrap-agent',
        name: 'Auto-Bootstrap Agent',
        role: 'Repo Discovery & Blueprinting',
        description: 'Inspects GitHub/GitLab/Bitbucket manifests, detects runtime stack, ports, databases, and builds the multi-cloud architecture blueprint.',
        color: '#38bdf8',
        letter: 'B',
        emoji: '🔍',
        taskType: 'analysis' as AgentTaskType,
        capabilities: ['repo-research', 'stack-detection', 'dockerfile-audit', 'dependency-scan', 'architecture-blueprint'],
        mcpServers: ['github-api', 'gitlab-api', 'bitbucket-api'],
    },
    {
        id: 'infra-agent',
        name: 'Infrastructure Agent',
        role: 'Platform & Infrastructure',
        description: 'Generates multi-cloud OpenTofu/Terraform templates (AWS, GCP, Azure, K8s), runs Checkov CIS security scans, and computes structured plan diffs.',
        color: '#818cf8',
        letter: 'I',
        emoji: '🏗',
        taskType: 'iac_generation' as AgentTaskType,
        capabilities: ['opentofu', 'terraform', 'checkov', 'multi-cloud', 'vpc', 'ecs', 'cloud-run', 'container-apps', 'k8s'],
        mcpServers: ['aws-cloud-control', 'aws-iac', 'opentofu-mcp', 'gcp-cloudrun-mcp'],
    },
    {
        id: 'finops-agent',
        name: 'FinOps Agent',
        role: 'Financial Operations',
        description: 'Computes 4-cloud cost comparisons, enforces OPA/Rego budget guardrails, detects spend anomalies, and generates Graviton/Spot IaC patches.',
        color: '#fbbf24',
        letter: 'F',
        emoji: '💰',
        taskType: 'cost_calc' as AgentTaskType,
        capabilities: ['cost-estimation', 'infracost', 'budget-validation', 'opa-rego', 'graviton', 'anomaly-guard'],
        mcpServers: ['aws-pricing', 'gcp-billing-mcp', 'infracost-mcp'],
    },
    {
        id: 'pipeline-agent',
        name: 'Pipeline Agent',
        role: 'CI/CD & Supply Chain QA',
        description: 'Synthesizes OIDC-hardened GitHub Actions workflows, verifies Hadolint/OCI digests, prepares Setup PRs, and automates release promotion.',
        color: '#34d399',
        letter: 'P',
        emoji: '🔄',
        taskType: 'pipeline' as AgentTaskType,
        capabilities: ['github-actions', 'hadolint', 'oci-digest', 'cosign-sbom', 'setup-pr', 'jest', 'e2e'],
        mcpServers: ['mcpdoc-github-actions', 'github-pr-mcp'],
    },
    {
        id: 'sre-agent',
        name: 'SRE Agent',
        role: 'Site Reliability & Self-Healing',
        description: 'Executes Sense→Analyze→Act→Verify (SAAV) remediation runbooks, handles multi-cloud alarm webhooks, autoscales pods, and triggers safe rollbacks.',
        color: '#f87171',
        letter: 'S',
        emoji: '🛡',
        taskType: 'incident_rca' as AgentTaskType,
        capabilities: ['saav-loop', 'yaml-runbooks', 'auto-remediation', 'cloud-scale', 'deploy-rollback', 'otel-traces'],
        mcpServers: ['aws-cloudwatch', 'prometheus-mcp', 'otel-collector'],
    },
];

// ─── Runtime State ───────────────────────────────────────────────

export interface AgentState extends AgentDef {
    status: 'idle' | 'working' | 'error';
    lastActivity: string | null;
    stats: { totalRuns: number; failedRuns?: number; successRate: number; avgDurationSec: number; lastError: string | null };
}

@Injectable()
export class AgentsService {
    private agentStates = new Map<string, Map<string, AgentState>>();
    private hydratedUsers = new Set<string>();

    constructor(
        private prisma: PrismaService,
        private eventEmitter: EventEmitter2,
        private kagentBridge: KagentBridgeService,
        private tokenBudget: TokenBudgetService,
        private tenants: TenantsService,
    ) {}

    async getAgents(userId: string) {
        await this.hydrateCustomAgents(userId);
        return this.getUserAgentsSync(userId);
    }

    getToolsCatalog() {
        return AGENT_TOOLS_CATALOG;
    }

    runEvaluationBenchmark() {
        return runMultiStackBenchmarkSuite();
    }

    /**
     * Faz 11 (Z2): Air-Gapped / On-Premises & Cloud Runtime Profile
     */
    getRuntimeProfile() {
        const ollamaUrl = process.env.OLLAMA_BASE_URL || null;
        const harborUrl = process.env.HARBOR_REGISTRY_URL || null;
        const tofuMirrorUrl = process.env.OPENTOFU_MIRROR_URL || null;
        const airGappedEnabled = Boolean(ollamaUrl || harborUrl || process.env.AIR_GAPPED_MODE === 'true');

        return {
            mode: airGappedEnabled ? 'air-gapped-onprem' : 'hybrid-cloud-control-plane',
            airGappedReady: true,
            llmProviders: {
                gemini: Boolean(process.env.GEMINI_API_KEY),
                anthropic: Boolean(process.env.ANTHROPIC_API_KEY),
                openai: Boolean(process.env.OPENAI_API_KEY),
                ollamaLocal: ollamaUrl || 'http://localhost:11434 (configurable via OLLAMA_BASE_URL)',
            },
            registries: {
                primary: harborUrl || 'ghcr.io',
                harborOnPrem: harborUrl || 'harbor.internal.corp/orbitron (configurable via HARBOR_REGISTRY_URL)',
                openTofuProviderMirror:
                    tofuMirrorUrl || 'https://mirror.internal.corp/opentofu (configurable via OPENTOFU_MIRROR_URL)',
            },
            kagentRuntime: {
                inClusterUrl: process.env.KAGENT_CONTROLLER_URL || 'http://kagent-controller.kagent-system:8080',
                namespaceIsolation: 'tenant-<orgId> (NetworkPolicy + ResourceQuota enforced)',
            },
        };
    }

    /**
     * Faz 11 (Z1): BYOA — Bring Your Own Agent registration in isolated tenant namespace
     */
    async registerCustomAgent(
        userId: string,
        data: {
            name: string;
            role: string;
            description: string;
            emoji?: string;
            color?: string;
            capabilities?: string[];
            mcpServers?: string[];
            customPrompt?: string;
            model?: string;
        },
    ) {
        if (!data?.name || !data?.role) {
            throw new BadRequestException('Agent name and role are required');
        }
        const org = await this.tenants.getOrCreateOrgForUser(userId);
        const slug = data.name
            .toLowerCase()
            .replace(/[^a-z0-9-]/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-|-$/g, '');
        const agentId = `custom-${slug || 'agent'}`;
        const isolatedNamespace = `tenant-${org.id.substring(0, 8)}-byoa`;

        const customAgent: AgentState = {
            id: agentId,
            name: data.name,
            role: `${data.role} (${isolatedNamespace})`,
            description: data.description || `Custom BYOA agent running in isolated namespace ${isolatedNamespace}.`,
            color: data.color || '#c084fc',
            letter: data.name.charAt(0).toUpperCase() || 'C',
            emoji: data.emoji || '🧩',
            taskType: 'analysis',
            capabilities: data.capabilities?.length ? data.capabilities : ['custom-runbook', 'repo-audit', 'policy-gate'],
            mcpServers: data.mcpServers?.length ? data.mcpServers : ['byoa-mcp-server'],
            isCustom: true,
            isolatedNamespace,
            status: 'idle',
            lastActivity: new Date().toISOString(),
            stats: { totalRuns: 0, failedRuns: 0, successRate: 100, avgDurationSec: 0, lastError: null },
        };

        // Ensure user agent map is initialized and insert custom agent
        await this.hydrateCustomAgents(userId);
        this.getUserAgentsSync(userId);
        this.agentStates.get(userId)!.set(agentId, customAgent);

        const persistedMeta = JSON.stringify({
            name: customAgent.name,
            role: data.role,
            description: customAgent.description,
            emoji: customAgent.emoji,
            color: customAgent.color,
            capabilities: customAgent.capabilities,
            mcpServers: customAgent.mcpServers,
            isolatedNamespace,
            instructions: data.customPrompt || `BYOA Agent (${data.name}) in ${isolatedNamespace}`,
        });

        await this.prisma.agentConfig
            .upsert({
                where: { userId_agentId: { userId, agentId } },
                create: {
                    userId,
                    agentId,
                    enabled: true,
                    model: data.model || 'gemini-2.5-flash',
                    maxTokens: 4096,
                    temperature: 0.5,
                    customPrompt: `${BYOA_META_PREFIX}${persistedMeta}`,
                },
                update: {
                    enabled: true,
                    model: data.model || 'gemini-2.5-flash',
                    customPrompt: `${BYOA_META_PREFIX}${persistedMeta}`,
                },
            })
            .catch(() => {});

        await this.prisma.auditLog
            .create({
                data: {
                    userId,
                    action: 'agent.byoa_registered',
                    resource: `${agentId}@${isolatedNamespace}`,
                    metadata: JSON.stringify({
                        name: data.name,
                        role: data.role,
                        isolatedNamespace,
                        mcpServers: customAgent.mcpServers,
                    }),
                },
            })
            .catch(() => {});

        this.eventEmitter.emit('activity.new', {
            userId,
            agentId,
            text: `🧩 Registered Custom BYOA Agent "${data.name}" in isolated namespace ${isolatedNamespace}`,
            color: customAgent.color,
            type: 'byoa_registered',
        });

        return {
            registered: true,
            isolatedNamespace,
            agent: customAgent,
        };
    }

    async deleteCustomAgent(userId: string, agentId: string) {
        if (!agentId.startsWith('custom-')) {
            throw new BadRequestException('Built-in Orbitron agents cannot be deleted.');
        }
        await this.hydrateCustomAgents(userId);
        const stateMap = this.agentStates.get(userId);
        const existing = stateMap?.get(agentId);
        if (!existing) {
            throw new NotFoundException('Custom BYOA agent not found');
        }

        stateMap?.delete(agentId);
        await this.prisma.agentConfig
            .deleteMany({ where: { userId, agentId } })
            .catch(() => {});

        await this.prisma.auditLog
            .create({
                data: {
                    userId,
                    action: 'agent.byoa_deleted',
                    resource: agentId,
                    metadata: JSON.stringify({ name: existing.name }),
                },
            })
            .catch(() => {});

        this.eventEmitter.emit('activity.new', {
            userId,
            agentId,
            text: `🗑️ Removed Custom BYOA Agent "${existing.name}"`,
            color: '#94a3b8',
            type: 'byoa_deleted',
        });

        return { deleted: true, agentId };
    }

    async getAgent(userId: string, agentId: string) {
        await this.hydrateCustomAgents(userId);
        const agent = this.getUserAgentsSync(userId).find((a) => a.id === agentId);
        if (!agent) throw new NotFoundException('Agent not found');
        return agent;
    }

    async getAgentConfigForUser(userId: string, agentId: string, defaultTaskType: AgentTaskType) {
        const config = await this.prisma.agentConfig.findUnique({
            where: { userId_agentId: { userId, agentId } },
        }).catch(() => null);

        let resolvedCustomPrompt = config?.customPrompt ?? null;
        if (resolvedCustomPrompt?.startsWith(BYOA_META_PREFIX)) {
            try {
                const parsed = JSON.parse(resolvedCustomPrompt.slice(BYOA_META_PREFIX.length));
                resolvedCustomPrompt = parsed.instructions ?? null;
            } catch {
                resolvedCustomPrompt = null;
            }
        }

        return {
            enabled: config?.enabled ?? true,
            model: config?.model || this.tokenBudget.selectModel(defaultTaskType),
            maxTokens: config?.maxTokens ?? 4096,
            temperature: config?.temperature ?? 0.7,
            customPrompt: resolvedCustomPrompt,
        };
    }

    private async loadUserByokKeys(userId: string): Promise<Record<string, string>> {
        try {
            const rows = await this.prisma.apiKey.findMany({ where: { userId } });
            const secret = process.env.ENCRYPTION_KEY || 'orbitron-default-dev-key-32-chars!!';
            const keys: Record<string, string> = {};
            for (const r of rows) {
                const decrypted = decryptSecret(r.encryptedKey, secret);
                if (decrypted) {
                    keys[r.provider.toLowerCase()] = decrypted;
                }
            }
            return keys;
        } catch {
            return {};
        }
    }

    @OnEvent('agent.trigger')
    async onAgentTriggerEvent(payload: { userId?: string; agentId: string; task?: string; context?: Record<string, any> }) {
        if (!payload?.agentId) return;
        let targetUserId = payload.userId;
        if (!targetUserId) {
            const firstUser = await this.prisma.user.findFirst({ orderBy: { createdAt: 'asc' } }).catch(() => null);
            targetUserId = firstUser?.id;
        }
        if (!targetUserId) return;
        this.triggerAgent(targetUserId, payload.agentId, payload.task, undefined, payload.context).catch(() => null);
    }

    async triggerAgent(
        userId: string,
        agentId: string,
        task?: string,
        deploymentId?: string,
        extraContext?: Record<string, any>,
    ) {
        const agent = await this.getAgent(userId, agentId);
        const agentCfg = await this.getAgentConfigForUser(userId, agentId, agent.taskType);

        if (!agentCfg.enabled) {
            throw new BadRequestException(`${agent.name} is currently disabled in Agent Settings.`);
        }

        const context: Record<string, any> = { ...(extraContext || {}) };
        if (deploymentId) {
            const dep = await this.prisma.deployment
                .findFirst({ where: { userId, OR: [{ id: deploymentId }, { deployId: deploymentId }] } })
                .catch(() => null);
            if (dep) {
                context.deploymentId = dep.deployId;
                context.projectName = dep.projectName;
                context.provider = (dep as any).provider || (dep.region?.startsWith('gcp-') ? 'gcp' : dep.region?.startsWith('azure-') ? 'azure' : 'aws');
                context.region = dep.region;
                context.environment = dep.environment;
                context.budget = dep.budget;
                context.githubRepo = dep.githubRepo;
            }
        }

        const baseTask = task ?? `${agent.name}: Standard health check and optimization scan${context.projectName ? ` for ${context.projectName}` : ''}`;

        // Run async — don't block the HTTP response
        void this.executeAgent(userId, agentId, {
            task: baseTask,
            context,
            deploymentId: context.deploymentId || deploymentId,
        }).catch(() => null);

        return {
            message: `${agent.name} triggered`,
            agentId: agent.id,
            task: baseTask,
            model: agentCfg.model,
            deploymentId: context.deploymentId || deploymentId || null,
        };
    }

    /**
     * Unified awaitable Agent Execution Engine used by Deployments, SRE, FinOps, CostMonitor & Direct Triggers.
     */
    async executeAgent(
        userId: string,
        agentId: string,
        options: ExecuteAgentOptions,
    ): Promise<ExecuteAgentResult> {
        const agent = await this.getAgent(userId, agentId);
        const agentCfg = await this.getAgentConfigForUser(userId, agentId, agent.taskType);

        if (!agentCfg.enabled && !options.allowWhenDisabled) {
            return {
                executionId: null,
                agentId: agent.id,
                agentName: agent.name,
                status: 'skipped',
                model: agentCfg.model,
                steps: [],
                toolCalls: [],
                result: `${agent.name} is disabled in Agent Settings — stage skipped.`,
                usage: { model: agentCfg.model, inputTokens: 0, outputTokens: 0 },
                durationMs: 0,
            };
        }

        const baseTask = options.task;
        const taskStr = agentCfg.customPrompt
            ? `${baseTask}\n\nAdditional Agent Instructions:\n${agentCfg.customPrompt}`
            : baseTask;

        const org = await this.tenants.getOrCreateOrgForUser(userId);
        const estimatedTokens = 3000;
        const budgetDecision = await this.tokenBudget.resolveModelWithinBudget(
            org.id,
            agentCfg.model,
            estimatedTokens,
        );
        const model = budgetDecision.model;

        if (budgetDecision.downgraded) {
            this.eventEmitter.emit('activity.new', {
                userId,
                agentId: agent.id,
                text: `💡 FinOps Token Guardrail: Org token budget at ${budgetDecision.usagePct}% — downgraded ${agentCfg.model} → ${model}`,
                color: '#fbbf24',
                type: 'token_downgrade',
            });
        }

        const byokKeys = await this.loadUserByokKeys(userId);

        agent.status = 'working';
        agent.lastActivity = new Date().toISOString();
        agent.stats.totalRuns++;
        this.eventEmitter.emit('agent.updated', { userId, agent });
        this.eventEmitter.emit('agent.triggered', { userId, agentId: agent.id, task: baseTask, model });
        this.eventEmitter.emit('activity.new', {
            userId,
            agentId: agent.id,
            text: `${agent.emoji} ${agent.name}: Starting → "${baseTask.substring(0, 68)}"`,
            color: agent.color,
            type: 'task_start',
        });

        const startTime = Date.now();
        let execution: any = null;
        try {
            execution = await this.prisma.agentExecution.create({
                data: {
                    userId,
                    agentId: agent.id,
                    task: options.deploymentId ? `[${options.deploymentId}] ${baseTask}` : baseTask,
                    status: 'running',
                    steps: '[]',
                    toolCalls: '[]',
                },
            });
        } catch { /* schema migration may be pending */ }

        const steps: KagentStep[] = [];
        const toolCalls: any[] = [];

        try {
            const result = await this.kagentBridge.invokeAgent(
                agent.id,
                {
                    task: taskStr,
                    namespace: agent.isolatedNamespace || `tenant-${org.id.substring(0, 8)}`,
                    model,
                    maxTokens: agentCfg.maxTokens,
                    temperature: agentCfg.temperature,
                    context: options.context,
                    byokKeys,
                },
                (step, index) => {
                    steps.push(step);
                    if (step.type === 'act') {
                        const guardrail = evaluateToolGuardrail(agent.id, step.tool || '', (step.input as Record<string, any>) || {});
                        toolCalls.push({
                            tool: guardrail.canonicalTool,
                            rawTool: step.tool,
                            input: step.input,
                            output: step.output,
                            guardrailAllowed: guardrail.allowed,
                            guardrailReason: guardrail.reason,
                            durationMs: step.durationMs,
                            timestamp: step.timestamp,
                        });
                        this.prisma.auditLog.create({
                            data: {
                                userId,
                                action: guardrail.allowed ? 'agent.tool_call' : 'agent.tool_blocked',
                                resource: `${agent.id}:${guardrail.canonicalTool}`,
                                metadata: JSON.stringify({
                                    executionId: execution?.id,
                                    deploymentId: options.deploymentId || null,
                                    allowed: guardrail.allowed,
                                    reason: guardrail.reason,
                                }),
                            },
                        }).catch(() => {});
                    }
                    this.eventEmitter.emit('agent.step', {
                        userId,
                        agentId: agent.id,
                        executionId: execution?.id,
                        step,
                        stepIndex: index,
                    });
                    options.onStep?.(step, index);
                },
            );

            await this.tokenBudget.recordUsage(org.id, agent.id, agent.taskType, result.usage, execution?.id).catch(() => {});

            const durationMs = Date.now() - startTime;
            const finalStatus = result.status === 'blocked' ? 'blocked' : 'completed';

            if (execution) {
                await this.prisma.agentExecution.update({
                    where: { id: execution.id },
                    data: {
                        status: finalStatus === 'blocked' ? 'failed' : 'completed',
                        steps: JSON.stringify(steps),
                        toolCalls: JSON.stringify(toolCalls),
                        result: result.result ?? 'Task completed.',
                        durationMs,
                        completedAt: new Date(),
                    },
                }).catch(() => {});
            }

            if (finalStatus === 'blocked') {
                agent.stats.failedRuns = (agent.stats.failedRuns || 0) + 1;
            }
            agent.status = 'idle';
            agent.stats.avgDurationSec = Math.max(1, Math.round(durationMs / 1000));
            agent.stats.successRate = Math.round(
                ((agent.stats.totalRuns - (agent.stats.failedRuns || 0)) / Math.max(agent.stats.totalRuns, 1)) * 100,
            );
            this.eventEmitter.emit('agent.updated', { userId, agent });
            this.eventEmitter.emit('activity.new', {
                userId,
                agentId: agent.id,
                text: `${agent.emoji} ${agent.name}: ${finalStatus === 'blocked' ? '🛡️ Blocked by Guardrail' : '✅ Completed'} — ${toolCalls.length} tools in ${agent.stats.avgDurationSec}s`,
                color: finalStatus === 'blocked' ? '#fbbf24' : '#34d399',
                type: finalStatus === 'blocked' ? 'task_blocked' : 'task_complete',
            });

            return {
                executionId: execution?.id || null,
                agentId: agent.id,
                agentName: agent.name,
                status: finalStatus,
                model: result.usage?.model || model,
                steps,
                toolCalls,
                result: result.result ?? 'Task completed.',
                usage: result.usage,
                durationMs,
            };
        } catch (err: any) {
            const durationMs = Date.now() - startTime;
            agent.status = 'error';
            agent.stats.failedRuns = (agent.stats.failedRuns || 0) + 1;
            agent.stats.lastError = err.message;
            agent.stats.successRate = Math.round(
                ((agent.stats.totalRuns - agent.stats.failedRuns) / Math.max(agent.stats.totalRuns, 1)) * 100,
            );
            this.eventEmitter.emit('agent.updated', { userId, agent });
            this.eventEmitter.emit('activity.new', {
                userId,
                agentId: agent.id,
                text: `${agent.emoji} ${agent.name}: ❌ Failed — ${err.message?.substring(0, 80)}`,
                color: '#f87171',
                type: 'task_error',
            });

            if (execution) {
                await this.prisma.agentExecution.update({
                    where: { id: execution.id },
                    data: { status: 'failed', result: err.message, durationMs, completedAt: new Date() },
                }).catch(() => {});
            }

            return {
                executionId: execution?.id || null,
                agentId: agent.id,
                agentName: agent.name,
                status: 'failed',
                model,
                steps,
                toolCalls,
                result: err.message || 'Agent execution failed',
                usage: { model, inputTokens: 0, outputTokens: 0 },
                durationMs,
            };
        }
    }

    /**
     * Direct Guardrail-Enforced Tool Invocation through an Agent (POST /api/agents/:id/invoke-tool)
     */
    async invokeAgentTool(
        userId: string,
        agentId: string,
        toolName: string,
        input: Record<string, any> = {},
    ) {
        const agent = await this.getAgent(userId, agentId);
        if (!toolName || typeof toolName !== 'string') {
            throw new BadRequestException('Tool name is required');
        }

        const startedAt = Date.now();
        const guardrail = evaluateToolGuardrail(agent.id, toolName, input);
        let output = guardrail.reason;
        let metadata: Record<string, any> = {};

        if (guardrail.allowed) {
            const execRes = executeDeterministicAgentTool(guardrail.canonicalTool, input);
            output = execRes.output;
            metadata = execRes.metadata;
        }

        const durationMs = Math.max(1, Date.now() - startedAt);
        const now = new Date().toISOString();
        const step: KagentStep = {
            type: 'act',
            tool: guardrail.canonicalTool,
            input,
            output,
            timestamp: now,
            durationMs,
        };
        const toolCall = {
            tool: guardrail.canonicalTool,
            rawTool: toolName,
            input,
            output,
            guardrailAllowed: guardrail.allowed,
            guardrailReason: guardrail.reason,
            durationMs,
            timestamp: now,
        };

        agent.stats.totalRuns++;
        if (!guardrail.allowed) agent.stats.failedRuns = (agent.stats.failedRuns || 0) + 1;
        agent.stats.successRate = Math.round(
            ((agent.stats.totalRuns - (agent.stats.failedRuns || 0)) / Math.max(agent.stats.totalRuns, 1)) * 100,
        );
        agent.lastActivity = now;

        const execution = await this.prisma.agentExecution
            .create({
                data: {
                    userId,
                    agentId: agent.id,
                    task: `Direct Tool Invocation: ${guardrail.canonicalTool}`,
                    status: guardrail.allowed ? 'completed' : 'failed',
                    steps: JSON.stringify([step]),
                    toolCalls: JSON.stringify([toolCall]),
                    result: output,
                    durationMs,
                    completedAt: new Date(),
                },
            })
            .catch(() => null);

        await this.prisma.auditLog
            .create({
                data: {
                    userId,
                    action: guardrail.allowed ? 'agent.tool_call' : 'agent.tool_blocked',
                    resource: `${agent.id}:${guardrail.canonicalTool}`,
                    metadata: JSON.stringify({
                        executionId: execution?.id || null,
                        directInvocation: true,
                        allowed: guardrail.allowed,
                        reason: guardrail.reason,
                    }),
                },
            })
            .catch(() => {});

        this.eventEmitter.emit('agent.updated', { userId, agent });
        this.eventEmitter.emit('activity.new', {
            userId,
            agentId: agent.id,
            text: `${agent.emoji} ${agent.name} → ${guardrail.canonicalTool}: ${guardrail.allowed ? '✅ Executed' : '🛡️ Blocked'}`,
            color: guardrail.allowed ? '#34d399' : '#fbbf24',
            type: guardrail.allowed ? 'tool_call' : 'tool_blocked',
        });

        return {
            executionId: execution?.id || null,
            agentId: agent.id,
            tool: guardrail.canonicalTool,
            guardrail,
            output,
            metadata,
            durationMs,
        };
    }

    async getRecentExecutions(userId: string, agentId?: string, deploymentId?: string, limit = 15) {
        try {
            const where: any = { userId };
            if (agentId) where.agentId = agentId;
            if (deploymentId) where.task = { contains: deploymentId };
            const rows = await this.prisma.agentExecution.findMany({
                where,
                orderBy: { createdAt: 'desc' },
                take: Math.min(Math.max(limit, 1), 50),
            });
            return rows.map((r) => ({
                ...r,
                steps: JSON.parse(r.steps || '[]'),
                toolCalls: JSON.parse(r.toolCalls || '[]'),
            }));
        } catch {
            return [];
        }
    }

    async getExecutions(userId: string, agentId: string, limit = 10) {
        try {
            return await this.prisma.agentExecution.findMany({
                where: { userId, agentId },
                orderBy: { createdAt: 'desc' },
                take: limit,
                select: {
                    id: true, agentId: true, task: true, status: true,
                    durationMs: true, createdAt: true, completedAt: true, result: true,
                },
            });
        } catch { return []; }
    }

    async getExecutionSteps(userId: string, executionId: string) {
        try {
            const exec = await this.prisma.agentExecution.findFirst({ where: { id: executionId, userId } });
            if (!exec) return null;
            return {
                ...exec,
                steps: JSON.parse(exec.steps),
                toolCalls: JSON.parse(exec.toolCalls),
            };
        } catch { return null; }
    }

    async completeAgent(userId: string, agentId: string, output?: string, success = true) {
        await this.hydrateCustomAgents(userId);
        const agent = this.getUserAgentsSync(userId).find((a) => a.id === agentId);
        if (!agent) throw new NotFoundException('Agent not found');

        agent.status = success ? 'idle' : 'error';
        agent.lastActivity = new Date().toISOString();
        if (!success) agent.stats.lastError = output ?? 'Manual completion with failure';
        this.eventEmitter.emit('agent.updated', { userId, agent });
        this.eventEmitter.emit('activity.new', {
            userId,
            text: `${agent.emoji} ${agent.name}: ${success ? '✅ Completed' : '❌ Failed'} (manual)${output ? ' — ' + output.substring(0, 60) : ''}`,
            color: success ? '#34d399' : '#f87171',
            type: success ? 'task_complete' : 'task_error',
        });

        // best-effort: mark the latest running execution as completed/failed
        try {
            const running = await this.prisma.agentExecution.findFirst({
                where: { userId, agentId, status: 'running' },
                orderBy: { createdAt: 'desc' },
            });
            if (running) {
                await this.prisma.agentExecution.update({
                    where: { id: running.id },
                    data: {
                        status: success ? 'completed' : 'failed',
                        result: output ?? (success ? 'Manually completed' : 'Manually failed'),
                        completedAt: new Date(),
                    },
                });
            }
        } catch { /* migration may be pending */ }

        return { agentId, status: agent.status, output };
    }

    setAgentStatus(userId: string, agentId: string, status: 'idle' | 'working' | 'error') {
        const agent = this.getUserAgentsSync(userId).find((a) => a.id === agentId);
        if (agent) {
            agent.status = status;
            agent.lastActivity = new Date().toISOString();
            this.eventEmitter.emit('agent.updated', { userId, agent });
        }
    }

    private async hydrateCustomAgents(userId: string) {
        this.getUserAgentsSync(userId);
        if (this.hydratedUsers.has(userId)) return;
        this.hydratedUsers.add(userId);

        try {
            const rows = await this.prisma.agentConfig.findMany({
                where: { userId, agentId: { startsWith: 'custom-' } },
            });
            const stateMap = this.agentStates.get(userId)!;
            for (const row of rows) {
                if (stateMap.has(row.agentId)) continue;
                let meta: any = {};
                if (row.customPrompt?.startsWith(BYOA_META_PREFIX)) {
                    try {
                        meta = JSON.parse(row.customPrompt.slice(BYOA_META_PREFIX.length));
                    } catch {
                        meta = {};
                    }
                }
                const displayName = meta.name || row.agentId.replace(/^custom-/, '').replace(/-/g, ' ');
                const ns = meta.isolatedNamespace || `tenant-${userId.substring(0, 8)}-byoa`;
                stateMap.set(row.agentId, {
                    id: row.agentId,
                    name: displayName,
                    role: `${meta.role || 'Custom Agent'} (${ns})`,
                    description: meta.description || `Custom BYOA agent running in isolated namespace ${ns}.`,
                    color: meta.color || '#c084fc',
                    letter: displayName.charAt(0).toUpperCase() || 'C',
                    emoji: meta.emoji || '🧩',
                    taskType: 'analysis',
                    capabilities: Array.isArray(meta.capabilities) ? meta.capabilities : ['custom-runbook', 'repo-audit', 'policy-gate'],
                    mcpServers: Array.isArray(meta.mcpServers) ? meta.mcpServers : ['byoa-mcp-server'],
                    isCustom: true,
                    isolatedNamespace: ns,
                    status: 'idle',
                    lastActivity: null,
                    stats: { totalRuns: 0, failedRuns: 0, successRate: 100, avgDurationSec: 0, lastError: null },
                });
            }

            // Rehydrate historical run counts from AgentExecution
            const counts = await this.prisma.agentExecution.groupBy({
                by: ['agentId', 'status'],
                where: { userId },
                _count: { id: true },
            }).catch(() => [] as any[]);

            for (const c of counts) {
                const ag = stateMap.get(c.agentId);
                if (!ag) continue;
                const n = c._count?.id || 0;
                ag.stats.totalRuns += n;
                if (c.status === 'failed') {
                    ag.stats.failedRuns = (ag.stats.failedRuns || 0) + n;
                }
            }
            for (const ag of stateMap.values()) {
                if (ag.stats.totalRuns > 0) {
                    ag.stats.successRate = Math.round(
                        ((ag.stats.totalRuns - (ag.stats.failedRuns || 0)) / ag.stats.totalRuns) * 100,
                    );
                }
            }
        } catch {
            // DB unavailable during unit tests
        }
    }

    private getUserAgentsSync(userId: string): AgentState[] {
        if (!this.agentStates.has(userId)) {
            const stateMap = new Map<string, AgentState>();
            for (const def of AGENT_DEFINITIONS) {
                stateMap.set(def.id, {
                    ...JSON.parse(JSON.stringify(def)),
                    status: 'idle',
                    lastActivity: null,
                    stats: { totalRuns: 0, failedRuns: 0, successRate: 100, avgDurationSec: 0, lastError: null },
                });
            }
            this.agentStates.set(userId, stateMap);
        }
        return Array.from(this.agentStates.get(userId)!.values());
    }
}
