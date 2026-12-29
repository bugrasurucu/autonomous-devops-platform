import type { AgentId } from '../agents/definitions';

export type StageId = 'analyze' | 'generate' | 'verify' | 'cost' | 'approval' | 'provision' | 'release';
export type StageStatus = 'pending' | 'running' | 'passed' | 'warning' | 'failed' | 'skipped' | 'waiting';

export interface Finding {
    id: string;
    level: 'error' | 'warning' | 'info';
    message: string;
    file?: string;
    resource?: string;
}

/** One tool run. `executed: false` means the tool did not run, and `summary` says why. */
export interface Check {
    id: string;
    tool: string;
    executed: boolean;
    /** null when not executed or when the tool gave no verdict */
    ok: boolean | null;
    /** true when a failure of this check stops the pipeline */
    blocking: boolean;
    summary: string;
    findings?: Finding[];
    durationMs?: number;
    /** a saved plan against a real account; approving the deployment applies exactly this one */
    cloudPlan?: CloudPlan;
}

export interface CloudPlan {
    /** SHA-256 of the plan file on the runner */
    digest: string;
    account: string;
    create: number;
    update: number;
}

export interface Review {
    agentId: AgentId;
    model: string | null;
    text: string | null;
    /** why there is no review (no model configured, token budget, provider error) */
    skipped?: string;
    /** set when another model than the chosen one wrote the review, and why */
    note?: string;
    inputTokens?: number;
    outputTokens?: number;
}

export interface StageRecord {
    id: StageId;
    title: string;
    agentId: AgentId | null;
    status: StageStatus;
    summary: string;
    checks: Check[];
    review?: Review;
    startedAt?: string;
    finishedAt?: string;
}

export interface ReleaseEntry {
    image: string;
    commit: string | null;
    at: string;
    /** not-applied: built, but the cluster did not take it (image load or kubectl apply failed) */
    result: 'healthy' | 'unhealthy' | 'build-failed' | 'not-applied' | 'rolled-back';
}

export interface ReleaseState {
    container: string;
    port: number;
    containerPort: number;
    image: string | null;
    status: 'building' | 'starting' | 'healthy' | 'unhealthy' | 'stopped' | 'build-failed';
    url: string | null;
    /** docker: `container` runs the app; kubernetes: the app runs in `namespace`, `container` forwards the port to it */
    platform?: 'docker' | 'kubernetes';
    namespace?: string;
    dockerfile?: 'repository' | 'generated';
    buildSeconds?: number;
    lastProbe?: { at: string; reachable: boolean; status: number | null; ms: number };
    log?: string;
    /** Deployment.variablesChangedAt of the variables it was started with; missing or null when there were none */
    variablesAt?: string | null;
    history: ReleaseEntry[];
}

export const STAGES: Array<{ id: StageId; title: string; agentId: AgentId | null }> = [
    { id: 'analyze', title: 'Analyze repository', agentId: 'bootstrap-agent' },
    { id: 'generate', title: 'Generate bundle', agentId: 'infra-agent' },
    { id: 'verify', title: 'Validate and scan', agentId: 'pipeline-agent' },
    { id: 'cost', title: 'Cost and budget', agentId: 'finops-agent' },
    { id: 'approval', title: 'Approval', agentId: null },
    { id: 'provision', title: 'Provision infrastructure', agentId: 'infra-agent' },
    { id: 'release', title: 'Build, run and probe', agentId: 'sre-agent' },
];

export function freshPipeline(): StageRecord[] {
    return STAGES.map((s) => ({ ...s, status: 'pending', summary: '', checks: [] }));
}
