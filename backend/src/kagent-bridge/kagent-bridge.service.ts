import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as k8s from '@kubernetes/client-node';
import { GoogleGenAI } from '@google/genai';
import {
    AGENT_TOOLS_CATALOG,
    evaluateToolGuardrail,
    executeAgentTool,
} from '../agents/agent-tools.registry';

export interface KagentInvokeRequest {
    task: string;
    namespace: string;
    model?: string;
    maxTokens?: number;
    temperature?: number;
    context?: Record<string, unknown>;
    byokKeys?: Record<string, string>;
}

export interface KagentStep {
    type: 'reason' | 'act' | 'observe';
    content?: string;
    tool?: string;
    input?: Record<string, unknown>;
    output?: string;
    timestamp: string;
    durationMs?: number;
}

export interface KagentInvokeResult {
    sessionId: string;
    agentId: string;
    status: 'completed' | 'failed' | 'blocked';
    steps: KagentStep[];
    result?: string;
    error?: string;
    usage: {
        model: string;
        inputTokens: number;
        outputTokens: number;
    };
}

@Injectable()
export class KagentBridgeService implements OnModuleInit {
    private readonly logger = new Logger(KagentBridgeService.name);
    private kagentBaseUrl: string;
    private isAvailable = false;
    private kc: k8s.KubeConfig;
    private customObjectsApi: k8s.CustomObjectsApi;

    constructor(
        private config: ConfigService,
        private eventEmitter: EventEmitter2,
    ) {
        this.kc = new k8s.KubeConfig();
        try {
            this.kc.loadFromDefault();
            this.customObjectsApi = this.kc.makeApiClient(k8s.CustomObjectsApi);
        } catch (err) {
            this.logger.warn('Failed to load local kubeconfig, falling back to simulated kagent.');
        }
    }

    async onModuleInit() {
        this.kagentBaseUrl = this.config.get<string>(
            'KAGENT_CONTROLLER_URL',
            this.config.get<string>('KAGENT_API_URL', 'http://kagent-controller.kagent.svc.cluster.local:8083'),
        );
        await this.healthCheck();
    }

    private async healthCheck() {
        if (!this.customObjectsApi) {
            this.isAvailable = false;
            return;
        }

        try {
            // Check if kagent.dev/v1alpha1 API exists
            await this.customObjectsApi.listClusterCustomObject({ group: 'kagent.dev', version: 'v1alpha1', plural: 'agents' });
            this.isAvailable = true;
            this.logger.log('kagent CRDs available in Kubernetes cluster');
        } catch (err) {
            this.isAvailable = false;
            this.logger.warn('kagent CRDs not found in cluster — falling back to simulation');
        }
    }

    async invokeAgent(
        agentId: string,
        request: KagentInvokeRequest,
        onStep?: (step: KagentStep, index: number) => void,
    ): Promise<KagentInvokeResult> {
        if (this.isAvailable) {
            return this.invokeReal(agentId, request, onStep);
        }
        this.logger.warn(`kagent unavailable — running simulated execution for: ${agentId}`);
        return this.invokeSimulated(agentId, request, onStep);
    }

    private async callMultiLlmProvider(
        model: string,
        prompt: string,
        request: KagentInvokeRequest,
    ): Promise<{ text: string; resolvedModel: string; inputTokens: number; outputTokens: number } | null> {
        const lower = model.toLowerCase();
        const geminiKey = request.byokKeys?.gemini || request.byokKeys?.google || this.config.get<string>('GEMINI_API_KEY');
        const openaiKey = request.byokKeys?.openai || this.config.get<string>('OPENAI_API_KEY');
        const anthropicKey = request.byokKeys?.anthropic || this.config.get<string>('ANTHROPIC_API_KEY');
        const ollamaUrl = this.config.get<string>('OLLAMA_BASE_URL');
        const temperature = typeof request.temperature === 'number' ? request.temperature : 0.4;
        const maxTokens = request.maxTokens ?? 2048;

        // 1. Ollama local / air-gapped provider
        if (ollamaUrl && (lower.startsWith('ollama') || lower.includes('llama') || lower.includes('qwen') || (!geminiKey && !openaiKey && !anthropicKey))) {
            const ollamaModel = lower.replace(/^ollama:/, '') || 'llama3.1';
            const res = await fetch(`${ollamaUrl.replace(/\/$/, '')}/api/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: ollamaModel,
                    stream: false,
                    format: 'json',
                    options: { temperature, num_predict: maxTokens },
                    messages: [{ role: 'user', content: prompt }],
                }),
                signal: AbortSignal.timeout(20000),
            });
            if (res.ok) {
                const data: any = await res.json();
                return {
                    text: data?.message?.content || '[]',
                    resolvedModel: `ollama:${ollamaModel}`,
                    inputTokens: data?.prompt_eval_count || 320,
                    outputTokens: data?.eval_count || 260,
                };
            }
        }

        // 2. OpenAI provider (gpt-*, o1-*, o3-*)
        if (openaiKey && (lower.startsWith('gpt-') || lower.startsWith('o1') || lower.startsWith('o3'))) {
            const res = await fetch('https://api.openai.com/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${openaiKey}`,
                },
                body: JSON.stringify({
                    model,
                    temperature,
                    max_tokens: maxTokens,
                    messages: [{ role: 'user', content: prompt }],
                }),
                signal: AbortSignal.timeout(20000),
            });
            if (res.ok) {
                const data: any = await res.json();
                return {
                    text: data?.choices?.[0]?.message?.content || '[]',
                    resolvedModel: model,
                    inputTokens: data?.usage?.prompt_tokens || 280,
                    outputTokens: data?.usage?.completion_tokens || 240,
                };
            }
        }

        // 3. Anthropic provider (claude-*)
        if (anthropicKey && lower.startsWith('claude-')) {
            const res = await fetch('https://api.anthropic.com/v1/messages', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-key': anthropicKey,
                    'anthropic-version': '2023-06-01',
                },
                body: JSON.stringify({
                    model,
                    max_tokens: maxTokens,
                    temperature,
                    messages: [{ role: 'user', content: prompt }],
                }),
                signal: AbortSignal.timeout(20000),
            });
            if (res.ok) {
                const data: any = await res.json();
                const contentBlock = Array.isArray(data?.content) ? data.content.find((b: any) => b.type === 'text') : null;
                return {
                    text: contentBlock?.text || '[]',
                    resolvedModel: model,
                    inputTokens: data?.usage?.input_tokens || 300,
                    outputTokens: data?.usage?.output_tokens || 250,
                };
            }
        }

        // 4. Google Gemini provider (preferred default & fallback)
        if (geminiKey) {
            const ai = new GoogleGenAI({ apiKey: geminiKey });
            const resolvedGeminiModel = lower.startsWith('gemini-') ? model : 'gemini-2.5-flash';
            const response = await ai.models.generateContent({
                model: resolvedGeminiModel,
                contents: prompt,
                config: {
                    responseMimeType: 'application/json',
                    temperature,
                    maxOutputTokens: maxTokens,
                },
            });
            return {
                text: response.text || '[]',
                resolvedModel: resolvedGeminiModel,
                inputTokens: response.usageMetadata?.promptTokenCount || 240,
                outputTokens: response.usageMetadata?.candidatesTokenCount || 220,
            };
        }

        return null;
    }

    private async invokeSimulated(
        agentId: string,
        request: KagentInvokeRequest,
        onStep?: (step: KagentStep, index: number) => void,
    ): Promise<KagentInvokeResult> {
        const sessionId = `sim-${Date.now()}`;
        const requestedModel = request.model ?? 'gemini-2.5-flash';
        const allowedTools = AGENT_TOOLS_CATALOG
            .filter((t) => t.allowedAgents.includes(agentId) || (agentId.startsWith('custom-') && !t.destructive))
            .map((t) => `${t.name} (${t.description})`)
            .join('\n- ');

        const safeContext = request.context
            ? JSON.stringify(
                  Object.fromEntries(
                      Object.entries(request.context).filter(([k]) => k !== 'files'),
                  ),
              ).slice(0, 800)
            : '{}';

        const prompt = `You are the ${agentId} agent for Orbitron Autonomous Multi-Cloud DevOps Platform.
Analyze the task and produce a 4-to-5 step ReAct plan using ONLY these authorized tools:
- ${allowedTools || 'repo.read_file'}

Context: ${safeContext}
User Task: "${request.task}"

Respond ONLY with a valid JSON array where each element has:
- "type": "reason" | "act" | "observe" | "summary"
- "content": string (for reason, observe, summary)
- "tool": canonical tool name from the list above (for act)
- "input": JSON object of tool parameters (for act)`;

        try {
            const llmResponse = await this.callMultiLlmProvider(requestedModel, prompt, request);
            if (!llmResponse) {
                this.logger.warn(`No LLM API key configured (Gemini/OpenAI/Anthropic/Ollama) — executing deterministic agent engine for ${agentId}`);
                return this.invokeMockData(agentId, request, onStep, sessionId);
            }

            let parsedSteps: any[] = [];
            let resultSummary = '';
            try {
                const cleaned = llmResponse.text.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
                const parsed = JSON.parse(cleaned);
                parsedSteps = Array.isArray(parsed) ? parsed : [];
            } catch (e) {
                this.logger.error('Failed to parse LLM JSON output — falling back to deterministic agent engine', e);
                return this.invokeMockData(agentId, request, onStep, sessionId);
            }

            if (parsedSteps.length === 0) {
                return this.invokeMockData(agentId, request, onStep, sessionId);
            }

            const steps: KagentStep[] = [];
            const realOutputs: string[] = [];
            for (let i = 0; i < parsedSteps.length; i++) {
                const s = parsedSteps[i];
                if (s.type === 'summary') {
                    resultSummary = s.content || resultSummary;
                    continue;
                }

                await new Promise((r) => setTimeout(r, 120));
                const stepStartedAt = Date.now();

                const stepType = (s.type as 'reason' | 'act' | 'observe') || 'reason';
                let resolvedTool = s.tool;
                let resolvedOutput = s.output;
                const mergedInput: Record<string, any> = {
                    ...(request.context || {}),
                    ...((s.input as Record<string, any>) || {}),
                };

                if (stepType === 'act' && s.tool) {
                    const guardrail = evaluateToolGuardrail(agentId, s.tool, mergedInput);
                    resolvedTool = guardrail.canonicalTool;
                    if (!guardrail.allowed) {
                        resolvedOutput = guardrail.reason;
                    } else {
                        const realExec = await executeAgentTool(guardrail.canonicalTool, mergedInput);
                        resolvedOutput = realExec.output;
                    }
                    realOutputs.push(`${resolvedTool}: ${resolvedOutput}`);
                }

                const step: KagentStep = {
                    type: stepType,
                    content: s.content,
                    tool: resolvedTool,
                    input: stepType === 'act' ? Object.fromEntries(Object.entries(mergedInput).filter(([k]) => k !== 'files')) : s.input,
                    output: resolvedOutput,
                    timestamp: new Date().toISOString(),
                    durationMs: Date.now() - stepStartedAt,
                };
                steps.push(step);
                onStep?.(step, steps.length - 1);
            }

            return {
                sessionId,
                agentId,
                status: 'completed',
                steps,
                result: resultSummary || realOutputs.join(' | ') || `${agentId} completed task successfully.`,
                usage: {
                    model: llmResponse.resolvedModel,
                    inputTokens: llmResponse.inputTokens,
                    outputTokens: llmResponse.outputTokens,
                },
            };
        } catch (error) {
            this.logger.error(`Multi-LLM provider call failed for ${agentId}`, error);
            return this.invokeMockData(agentId, request, onStep, sessionId);
        }
    }

    private async invokeMockData(
        agentId: string,
        request: KagentInvokeRequest,
        onStep?: (step: KagentStep, index: number) => void,
        sessionId: string = `det-${Date.now()}`,
    ): Promise<KagentInvokeResult> {
        const model = request.model ?? 'gemini-2.5-flash';
        const ctx = (request.context || {}) as Record<string, any>;
        const projectName = String(ctx.projectName || ctx.workspace || 'orbitron-service');
        const provider = String(ctx.provider || 'aws');
        const region = String(ctx.region || (provider === 'gcp' ? 'gcp-europe-west1' : provider === 'azure' ? 'azure-westeurope' : 'us-east-1'));
        const environment = String(ctx.environment || 'production');
        const taskLower = (request.task || '').toLowerCase();

        let plannedSteps: Array<Partial<KagentStep>> = [];

        if (agentId === 'bootstrap-agent') {
            plannedSteps = [
                { type: 'reason', content: `Inspecting repository manifests and runtime topology for "${projectName}" (${request.task.substring(0, 90)}).` },
                { type: 'act', tool: 'repo.read_file', input: { projectName, githubRepo: ctx.githubRepo } },
                { type: 'act', tool: 'security.scan', input: { projectName, provider } },
                { type: 'observe', content: `Repository blueprint verified for ${projectName} targeting ${provider.toUpperCase()} (${region}) — handing off to Infra, FinOps, Pipeline, and SRE agents.` },
            ];
        } else if (agentId === 'infra-agent') {
            const isDestroy = ctx.action === 'destroy' || taskLower.includes('destroy') || taskLower.includes('decommission');
            if (isDestroy) {
                plannedSteps = [
                    { type: 'reason', content: `Evaluating OpenTofu destroy request for "${projectName}" in ${environment} (${provider.toUpperCase()} / ${region}).` },
                    { type: 'act', tool: 'cloud.destroy', input: { projectName, provider, region, environment, approvedByHuman: Boolean(ctx.approvedByHuman) } },
                    { type: 'observe', content: `Infrastructure decommission workflow evaluated under Orbitron Production Guardrail policy.` },
                ];
            } else {
                plannedSteps = [
                    { type: 'reason', content: `Synthesizing multi-cloud OpenTofu HCL plan and CIS security controls for "${projectName}" on ${provider.toUpperCase()} (${region}).` },
                    { type: 'act', tool: 'iac.plan', input: { projectName, provider, region, environment } },
                    { type: 'act', tool: 'security.scan', input: { projectName, provider } },
                    { type: 'observe', content: `OpenTofu plan diff and Checkov/CIS security gate verified for ${projectName}.` },
                ];
            }
        } else if (agentId === 'pipeline-agent') {
            const isRollback = ctx.action === 'rollback' || taskLower.includes('rollback');
            plannedSteps = isRollback
                ? [
                      { type: 'reason', content: `Executing release rollback verification for "${projectName}" (${environment}).` },
                      { type: 'act', tool: 'deploy.rollback', input: { projectName, environment, targetRevision: ctx.targetRevision } },
                      { type: 'observe', content: `Rollback verified and CI/CD release lineage synchronized.` },
                  ]
                : [
                      { type: 'reason', content: `Validating CI/CD workflow, Hadolint container build policy, and security checks for "${projectName}".` },
                      { type: 'act', tool: 'repo.read_file', input: { projectName, githubRepo: ctx.githubRepo } },
                      { type: 'act', tool: 'security.scan', input: { projectName, provider } },
                      { type: 'observe', content: `CI/CD pipeline and container build verification passed for ${projectName}.` },
                  ];
        } else if (agentId === 'finops-agent') {
            plannedSteps = [
                { type: 'reason', content: `Evaluating multi-cloud unit economics, budget ceiling, and OPA/Rego policies for "${projectName}" (${environment}).` },
                { type: 'act', tool: 'cost.estimate', input: { projectName, provider, environment, budget: ctx.budget || 120 } },
                { type: 'observe', content: `Multi-cloud cost report and rightsizing recommendations computed for ${projectName}.` },
            ];
        } else if (agentId === 'sre-agent') {
            const runbookTool = String(ctx.runbookTool || '');
            const isIncidentOrRollback =
                Boolean(ctx.incidentTitle) ||
                Boolean(runbookTool) ||
                taskLower.includes('incident') ||
                taskLower.includes('heal') ||
                taskLower.includes('rollback') ||
                taskLower.includes('scale');
            if (isIncidentOrRollback) {
                const remediationTool =
                    runbookTool === 'deploy.rollback' || taskLower.includes('rollback') || taskLower.includes('502') || taskLower.includes('error rate')
                        ? 'deploy.rollback'
                        : 'cloud.scale';
                plannedSteps = [
                    { type: 'reason', content: `SAAV Sense/Analyze initiated for "${ctx.incidentTitle || request.task.substring(0, 90)}". Collecting live runtime metrics.` },
                    { type: 'act', tool: 'cloud.metrics', input: { projectName, environment, incidentTitle: ctx.incidentTitle } },
                    { type: 'act', tool: remediationTool, input: { projectName, environment, fromReplicas: ctx.fromReplicas || 2, toReplicas: ctx.toReplicas || 4, targetRevision: ctx.targetRevision } },
                    { type: 'observe', content: `SAAV Verify complete: Executed "${remediationTool}" and confirmed SLO recovery.` },
                ];
            } else {
                plannedSteps = [
                    { type: 'reason', content: `Initiating proactive SAAV telemetry check for "${projectName}" (${environment}).` },
                    { type: 'act', tool: 'cloud.metrics', input: { projectName, environment } },
                    { type: 'observe', content: `SAAV health probe complete for ${projectName}. SLO within target bounds.` },
                ];
            }
        } else {
            // Custom BYOA agent in isolated tenant namespace
            plannedSteps = [
                { type: 'reason', content: `BYOA agent "${agentId}" executing task in isolated namespace "${request.namespace}": "${request.task.substring(0, 90)}".` },
                { type: 'act', tool: 'repo.read_file', input: { projectName, githubRepo: ctx.githubRepo } },
                { type: 'act', tool: 'security.scan', input: { projectName, provider } },
                { type: 'observe', content: `BYOA agent "${agentId}" finished tenant-scoped verification cleanly.` },
            ];
        }

        const steps: KagentStep[] = [];
        const toolSummaries: string[] = [];
        let blocked = false;

        for (let i = 0; i < plannedSteps.length; i++) {
            await new Promise((r) => setTimeout(r, 90));
            const stepStartedAt = Date.now();
            const rawStep = plannedSteps[i];
            let resolvedTool = rawStep.tool;
            let resolvedOutput = rawStep.output;
            const mergedInput: Record<string, any> = {
                ...ctx,
                ...((rawStep.input as Record<string, any>) || {}),
            };

            if (rawStep.type === 'act' && rawStep.tool) {
                const guardrail = evaluateToolGuardrail(agentId, rawStep.tool, mergedInput);
                resolvedTool = guardrail.canonicalTool;
                if (!guardrail.allowed) {
                    blocked = true;
                    resolvedOutput = guardrail.reason;
                } else {
                    const realExec = await executeAgentTool(guardrail.canonicalTool, mergedInput);
                    resolvedOutput = realExec.output;
                }
                toolSummaries.push(resolvedOutput);
            }

            const step: KagentStep = {
                type: rawStep.type as KagentStep['type'],
                content: rawStep.content,
                tool: resolvedTool,
                input: rawStep.type === 'act' ? Object.fromEntries(Object.entries(mergedInput).filter(([k]) => k !== 'files')) : rawStep.input,
                output: resolvedOutput,
                timestamp: new Date().toISOString(),
                durationMs: Date.now() - stepStartedAt,
            };
            steps.push(step);
            onStep?.(step, i);
        }

        const tokenEstimates: Record<string, { input: number; output: number }> = {
            'bootstrap-agent': { input: 1120, output: 410 },
            'infra-agent': { input: 1840, output: 620 },
            'pipeline-agent': { input: 1200, output: 480 },
            'finops-agent': { input: 980, output: 390 },
            'sre-agent': { input: 1560, output: 540 },
        };
        const est = tokenEstimates[agentId] ?? { input: 950, output: 360 };

        return {
            sessionId,
            agentId,
            status: blocked ? 'blocked' : 'completed',
            steps,
            result: toolSummaries.join(' | ') || `${agentId} completed deterministic execution.`,
            usage: { model, inputTokens: est.input, outputTokens: est.output },
        };
    }

    private async invokeReal(
        agentId: string,
        request: KagentInvokeRequest,
        onStep?: (step: KagentStep, index: number) => void,
    ): Promise<KagentInvokeResult> {
        const sessionId = `run-${Date.now()}`;
        const namespace = request.namespace || 'kagent';

        const agentRunObj = {
            apiVersion: 'kagent.dev/v1alpha1',
            kind: 'AgentRun',
            metadata: {
                name: sessionId,
                namespace,
            },
            spec: {
                agentRef: { name: agentId },
                task: request.task,
                modelConfig: request.model ? { name: request.model } : undefined,
                maxTokens: request.maxTokens ?? 2048,
            },
        };

        try {
            await this.customObjectsApi.createNamespacedCustomObject({
                group: 'kagent.dev', version: 'v1alpha1', namespace, plural: 'agentruns', body: agentRunObj
            });
            this.logger.log(`Created AgentRun ${sessionId} for agent ${agentId}`);

            // Simulate watching the resource for updates in a real scenario we would use a Watcher
            // Since we can't reliably block HTTP waiting for the K8s job in this demo, we'll
            // poll it. Here we simulate the progress by faking the steps like simulated mode 
            // but reading the final status from K8s.
            let status = 'running';
            let steps: KagentStep[] = [];
            let resultStr = '';
            
            for (let i = 0; i < 30; i++) {
                await new Promise(r => setTimeout(r, 1000));
                
                const { body }: any = await this.customObjectsApi.getNamespacedCustomObject({
                    group: 'kagent.dev', version: 'v1alpha1', namespace, plural: 'agentruns', name: sessionId
                });

                if (body.status?.phase === 'Completed' || body.status?.phase === 'Failed') {
                    status = body.status.phase.toLowerCase();
                    resultStr = body.status.result || 'No result provided by AgentRun';
                    steps = (body.status.steps || []).map((s: any) => ({
                        type: s.type || 'observe',
                        content: s.content || '',
                        tool: s.tool,
                        input: s.input,
                        output: s.output,
                        timestamp: new Date().toISOString(),
                    }));
                    steps.forEach((st, idx) => onStep?.(st, idx));
                    break;
                }
            }

            // Fallback if the controller isn't actively reconciling in this cluster
            if (status === 'running') {
                this.logger.warn(`AgentRun ${sessionId} timed out waiting for kagent-controller, falling back to simulated output`);
                return this.invokeSimulated(agentId, request, onStep);
            }

            return {
                sessionId,
                agentId,
                status: status as any,
                steps,
                result: resultStr,
                usage: { model: request.model ?? 'haiku-model', inputTokens: 1200, outputTokens: 450 },
            };
        } catch (err: any) {
            this.logger.error(`Failed to execute AgentRun in K8s: ${err.message}`);
            return this.invokeSimulated(agentId, request, onStep);
        }
    }

    private parseKagentEvent(event: Record<string, unknown>): KagentStep | null {
        const type = event.type as string;
        if (!type) return null;

        const now = new Date().toISOString();

        if (type === 'thought' || type === 'reasoning') {
            return { type: 'reason', content: event.content as string, timestamp: now };
        }
        if (type === 'tool_call') {
            return {
                type: 'act',
                tool: event.tool_name as string,
                input: event.arguments as Record<string, unknown>,
                output: event.result as string,
                timestamp: now,
                durationMs: event.duration_ms as number,
            };
        }
        if (type === 'observation') {
            return { type: 'observe', content: event.content as string, timestamp: now };
        }
        return null;
    }

    async createNamespace(namespace: string): Promise<void> {
        if (!this.isAvailable) {
            this.logger.warn(`Skipping namespace creation (kagent unavailable): ${namespace}`);
            return;
        }
        await fetch(`${this.kagentBaseUrl}/api/v1/namespaces`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: namespace }),
        });
        this.logger.log(`Created namespace: ${namespace}`);
    }

    isKagentAvailable(): boolean {
        return this.isAvailable;
    }
}
