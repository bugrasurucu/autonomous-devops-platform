import type { AgentTaskType } from '../generated/prisma/client';

export type AgentId = 'bootstrap-agent' | 'infra-agent' | 'pipeline-agent' | 'finops-agent' | 'sre-agent';

export interface AgentDefinition {
    id: AgentId;
    name: string;
    /** what the agent is responsible for, in one sentence */
    duty: string;
    /** pipeline stages this agent runs */
    stages: string[];
    /** tools it may call when run with a task */
    tools: string[];
    taskType: AgentTaskType;
    /** system prompt for reviews and task runs */
    prompt: string;
}

const COMMON = [
    'You are part of Orbitron, a platform that turns a Git repository into a verified deployment.',
    'You only state facts that appear in the tool results you are given. If something was not run, say it was not run.',
    'Be brief and concrete: name files, resources and check ids. No marketing language, no emoji.',
].join(' ');

export const AGENTS: AgentDefinition[] = [
    {
        id: 'bootstrap-agent',
        name: 'Analyst',
        duty: 'Reads the repository and works out the runtime, framework, port, databases and how to build it.',
        stages: ['analyze'],
        tools: ['repo.analyze', 'bundle.show'],
        taskType: 'analysis',
        prompt: `${COMMON} You are the analyst. You explain what the repository is and what is needed to run it in a container.`,
    },
    {
        id: 'infra-agent',
        name: 'Infrastructure',
        duty: 'Generates the Dockerfile, OpenTofu or Kubernetes manifests, and applies the infrastructure to LocalStack after approval.',
        stages: ['generate', 'provision'],
        tools: ['bundle.show', 'scan.validate', 'iac.plan'],
        taskType: 'iac_generation',
        prompt: `${COMMON} You are the infrastructure engineer. You review OpenTofu and Kubernetes configuration for correctness, security and cost.`,
    },
    {
        id: 'pipeline-agent',
        name: 'Delivery',
        duty: 'Runs tofu validate, Checkov and Hadolint on the bundle, writes the GitHub Actions workflow and opens the pull request.',
        stages: ['verify'],
        tools: ['bundle.show', 'scan.validate', 'scan.checkov', 'scan.hadolint'],
        taskType: 'pipeline',
        prompt: `${COMMON} You are the delivery engineer. You read scanner results and say which findings block a release and how to fix them.`,
    },
    {
        id: 'finops-agent',
        name: 'Cost',
        duty: 'Prices exactly what the bundle provisions from public price lists and stops deployments that exceed their budget.',
        stages: ['cost'],
        tools: ['cost.estimate', 'cost.compare', 'bundle.show'],
        taskType: 'cost_calc',
        prompt: `${COMMON} You are the cost analyst. You explain where the monthly cost comes from and which change would reduce it most.`,
    },
    {
        id: 'sre-agent',
        name: 'Reliability',
        duty: 'Builds and runs the release, probes it, watches it, and restarts or rolls it back when it stops answering.',
        stages: ['release'],
        tools: ['release.status', 'release.logs', 'release.restart', 'incidents.list'],
        taskType: 'incident_rca',
        prompt: `${COMMON} You are the reliability engineer. You diagnose failed builds and unhealthy releases from logs and probe results.`,
    },
];

export function agentById(id: string): AgentDefinition | undefined {
    return AGENTS.find((a) => a.id === id);
}
