import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { GithubService } from '../github/github.service';
import { extractJson, fastModelOf, LlmError, LlmKeys, LlmMessage } from '../llm/llm';
import { LlmService } from '../llm/llm.service';
import type { Review } from '../pipeline/types';
import { PrismaService } from '../prisma/prisma.service';
import { getContainerRuntime } from '../runtime/container-runtime';
import { TenantsService } from '../tenants/tenants.service';
import { TokenBudgetService } from '../token-budget/token-budget.service';
import { VariablesService } from '../variables/variables.service';
import { AgentDefinition, agentById, AgentId } from './definitions';
import { describeTools, toolByName } from './tools';

export interface AgentStep {
    n: number;
    thought: string;
    tool?: string;
    input?: unknown;
    observation?: string;
    answer?: string;
    error?: string;
}

const MAX_STEPS = 8;
const MAX_OBSERVATION = 6000;

/**
 * Runs agents against real results. Reviews: the agent reads what the tools reported and writes a short assessment.
 * Tasks: the agent decides which of its tools to call, sees each real result, and answers when it has enough.
 * Token usage is the provider's own count; nothing runs, and nothing is charged, without a configured model.
 */
@Injectable()
export class AgentRuntimeService {
    private readonly logger = new Logger(AgentRuntimeService.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly llm: LlmService,
        private readonly tokenBudget: TokenBudgetService,
        private readonly tenants: TenantsService,
        private readonly github: GithubService,
        private readonly events: EventEmitter2,
        private readonly variables: VariablesService,
    ) {}

    private async prepare(
        userId: string,
        def: AgentDefinition,
    ): Promise<{ model: string; keys: LlmKeys; system: string; orgId: string } | { skipped: string }> {
        const cfg = await this.prisma.agentConfig.findUnique({ where: { userId_agentId: { userId, agentId: def.id } } });
        if (cfg && !cfg.enabled) return { skipped: `${def.name} agent is turned off in Settings` };
        const { model, keys } = await this.llm.modelFor(userId, def.id);
        if (!model) return { skipped: 'No model is configured. Add a Gemini, Anthropic or OpenAI key (or OLLAMA_BASE_URL) to get agent reviews.' };
        const org = await this.tenants.getOrCreateOrgForUser(userId);
        try {
            await this.tokenBudget.checkBudget(org.id, 2000);
        } catch (e: any) {
            return { skipped: e?.message ?? 'Monthly token budget reached' };
        }
        const system = cfg?.customPrompt ? `${def.prompt}\n\nTeam instructions: ${cfg.customPrompt}` : def.prompt;
        return { model, keys, system, orgId: org.id };
    }

    private async record(orgId: string, def: AgentDefinition, model: string, inputTokens: number, outputTokens: number, executionId?: string) {
        if (!inputTokens && !outputTokens) return;
        await this.tokenBudget
            .recordUsage(orgId, def.id, def.taskType, { model, inputTokens, outputTokens }, executionId)
            .catch((e) => this.logger.warn(`usage not recorded: ${e.message}`));
    }

    /** A short assessment of real results by one agent. Never throws: a missing model or provider error is reported. */
    async review(userId: string, agentId: AgentId, task: string, facts: string, deployId?: string): Promise<Review> {
        const def = agentById(agentId);
        const prep = await this.prepare(userId, def);
        if ('skipped' in prep) return { agentId, model: null, text: null, skipped: prep.skipped };
        const started = Date.now();
        try {
            const res = await this.llm.complete(
                {
                    model: prep.model,
                    system: `${prep.system}\nAnswer in at most 120 words: a one-line verdict, then the most important points as short bullet lines starting with "- ".`,
                    messages: [{ role: 'user', content: `${task}\n\nResults from the tools that ran:\n${facts.slice(0, 12000)}` }],
                    maxTokens: 1500,
                    effort: 'low',
                    // advisory: a provider that is slow or down must not hold the pipeline for long
                    timeoutMs: 45_000,
                    // a busy model hands the review to its provider's quickest one, and the review says so
                    fallbackModel: fastModelOf(prep.model) ?? undefined,
                },
                prep.keys,
            );
            const exec = await this.prisma.agentExecution.create({
                data: {
                    userId,
                    agentId,
                    task: deployId ? `[${deployId}] ${task}` : task,
                    status: 'completed',
                    result: res.text,
                    steps: JSON.stringify([{ n: 1, thought: 'review', answer: res.text }]),
                    durationMs: Date.now() - started,
                    completedAt: new Date(),
                },
            });
            await this.record(prep.orgId, def, res.model, res.inputTokens, res.outputTokens, exec.id);
            if (res.fallbackFrom) this.logger.warn(`${def.id} review: ${res.fallbackFrom.model} failed, ${res.model} answered: ${res.fallbackFrom.error}`);
            return {
                agentId,
                model: res.model,
                text: res.text.trim(),
                inputTokens: res.inputTokens,
                outputTokens: res.outputTokens,
                ...(res.fallbackFrom
                    ? { note: `${res.fallbackFrom.model} did not answer (${res.fallbackFrom.reason}), so ${res.model} reviewed instead` }
                    : {}),
            };
        } catch (e: any) {
            const msg = e instanceof LlmError ? e.message : `review failed: ${String(e?.message ?? e).slice(0, 200)}`;
            return { agentId, model: prep.model, text: null, skipped: msg };
        }
    }

    /** Runs one agent on a task with its tools until it answers or MAX_STEPS is reached. */
    async runTask(userId: string, agentId: string, task: string, deployId?: string) {
        const def = agentById(agentId);
        if (!def) throw new NotFoundException(`Unknown agent ${agentId}`);
        if (!task?.trim()) throw new BadRequestException('Task is required');
        const prep = await this.prepare(userId, def);
        if ('skipped' in prep) throw new BadRequestException(prep.skipped);
        const deployment = deployId ? await this.prisma.deployment.findFirst({ where: { deployId, userId } }) : null;
        if (deployId && !deployment) throw new NotFoundException('Deployment not found');

        const exec = await this.prisma.agentExecution.create({ data: { userId, agentId, task: deployId ? `[${deployId}] ${task}` : task, status: 'running' } });
        const ctx = {
            userId,
            deployId,
            prisma: this.prisma,
            runtime: getContainerRuntime(),
            variables: this.variables,
            githubToken: await this.github.getRepoToken(userId),
        };
        const system = [
            prep.system,
            'You work in steps. Each reply must be exactly one JSON object and nothing else:',
            '{"thought": "<why>", "tool": "<tool name>", "input": {<arguments>}} to call a tool, or',
            '{"thought": "<why>", "answer": "<final answer for the user>"} when you are done.',
            `Tools:\n${describeTools(def.tools)}`,
            deployment
                ? `Deployment ${deployment.deployId}: ${deployment.githubRepo ?? 'no repository'} -> ${deployment.provider} ${deployment.region}, ${deployment.environment}, status ${deployment.status}.`
                : 'No deployment is selected; tools that need one will fail.',
        ].join('\n');

        const messages: LlmMessage[] = [{ role: 'user', content: task }];
        const steps: AgentStep[] = [];
        const toolCalls: Array<{ tool: string; input: unknown; ok: boolean; ms: number }> = [];
        let inputTokens = 0;
        let outputTokens = 0;
        let usedModel = prep.model;
        let answer: string | null = null;
        let failure: string | null = null;
        const started = Date.now();

        try {
            for (let n = 1; n <= MAX_STEPS && answer === null; n++) {
                const res = await this.llm.complete({ model: prep.model, system, messages, maxTokens: 4000, effort: 'medium', json: true }, prep.keys);
                inputTokens += res.inputTokens;
                outputTokens += res.outputTokens;
                usedModel = res.model;
                messages.push({ role: 'assistant', content: res.text });
                const parsed = extractJson(res.text);
                const step: AgentStep = { n, thought: String(parsed?.thought ?? '').slice(0, 1000) };
                if (!parsed || (!parsed.tool && parsed.answer === undefined)) {
                    step.error = 'reply was not one JSON object with "tool" or "answer"';
                    messages.push({ role: 'user', content: 'Reply with exactly one JSON object as described.' });
                } else if (parsed.answer !== undefined) {
                    answer = String(parsed.answer);
                    step.answer = answer;
                } else {
                    const name = String(parsed.tool);
                    const tool = def.tools.includes(name) ? toolByName(name) : undefined;
                    step.tool = name;
                    step.input = parsed.input ?? {};
                    if (!tool) {
                        step.error = `${name} is not one of this agent's tools`;
                        messages.push({ role: 'user', content: `Error: ${step.error}. Available: ${def.tools.join(', ')}` });
                    } else if (tool.needsDeployment && !deployment) {
                        step.error = `${name} needs a deployment`;
                        messages.push({ role: 'user', content: `Error: ${step.error}; none is selected.` });
                    } else {
                        const t0 = Date.now();
                        let observation: string;
                        let ok = true;
                        try {
                            const out = await tool.run(parsed.input ?? {}, ctx, deployment);
                            observation = JSON.stringify(out);
                        } catch (e: any) {
                            ok = false;
                            observation = JSON.stringify({ error: String(e?.message ?? e).slice(0, 400) });
                        }
                        if (observation.length > MAX_OBSERVATION) observation = `${observation.slice(0, MAX_OBSERVATION)}... (truncated)`;
                        step.observation = observation;
                        toolCalls.push({ tool: name, input: parsed.input ?? {}, ok, ms: Date.now() - t0 });
                        messages.push({ role: 'user', content: `Result of ${name}:\n${observation}` });
                    }
                }
                steps.push(step);
                this.events.emit('agent.step', { userId, executionId: exec.id, agentId, step });
            }
            if (answer === null) failure = `No answer after ${MAX_STEPS} steps`;
        } catch (e: any) {
            failure = e instanceof LlmError ? e.message : String(e?.message ?? e).slice(0, 300);
        }

        await this.record(prep.orgId, def, usedModel, inputTokens, outputTokens, exec.id);
        return this.prisma.agentExecution.update({
            where: { id: exec.id },
            data: {
                status: failure ? 'failed' : 'completed',
                steps: JSON.stringify(steps),
                toolCalls: JSON.stringify(toolCalls),
                result: answer ?? failure,
                durationMs: Date.now() - started,
                completedAt: new Date(),
            },
        });
    }
}
