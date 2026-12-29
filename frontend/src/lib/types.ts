/** Shapes returned by the API. Kept in one place so pages agree on what a field means. */

export type Provider = 'aws' | 'gcp' | 'azure' | 'kubernetes';
export type DeployStatus = 'pending' | 'running' | 'awaiting_approval' | 'success' | 'failed' | 'cancelled';
export type StageId = 'analyze' | 'generate' | 'verify' | 'cost' | 'approval' | 'provision' | 'release';
export type StageStatus = 'pending' | 'running' | 'passed' | 'warning' | 'failed' | 'skipped' | 'waiting';
export type AgentId = 'bootstrap-agent' | 'infra-agent' | 'pipeline-agent' | 'finops-agent' | 'sre-agent';

export interface Finding {
    id: string;
    level: 'error' | 'warning' | 'info';
    message: string;
    file?: string;
    resource?: string;
}

export interface Check {
    id: string;
    tool: string;
    executed: boolean;
    ok: boolean | null;
    blocking: boolean;
    summary: string;
    findings?: Finding[];
    durationMs?: number;
    /** set on a plan against a real AWS account */
    cloudPlan?: { digest: string; account: string; create: number; update: number };
}

export interface Review {
    agentId: AgentId;
    model: string | null;
    text: string | null;
    skipped?: string;
    note?: string;
    inputTokens?: number;
    outputTokens?: number;
}

export interface Stage {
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
    result: 'healthy' | 'unhealthy' | 'build-failed' | 'not-applied' | 'rolled-back';
}

export interface ReleaseState {
    container: string;
    port: number;
    containerPort: number;
    image: string | null;
    status: 'building' | 'starting' | 'healthy' | 'unhealthy' | 'stopped' | 'build-failed';
    url: string | null;
    /** kubernetes: the app runs in `namespace` of the runner's cluster; `container` forwards the port to it */
    platform?: 'docker' | 'kubernetes';
    namespace?: string;
    dockerfile?: 'repository' | 'generated';
    buildSeconds?: number;
    lastProbe?: { at: string; reachable: boolean; status: number | null; ms: number };
    log?: string;
    /** the change of the variables it was started with */
    variablesAt?: string | null;
    history: ReleaseEntry[];
}

/** Names only: the API never returns a value. */
export interface Variables {
    variables: Array<{ name: string; updatedAt: string }>;
    /** from the repository's .env.example, without a value so far */
    suggested: string[];
    /** what runs was started before the last change */
    pending: boolean;
}

export interface RepoAnalysis {
    host: 'github' | 'gitlab' | 'bitbucket';
    repo: string;
    directory?: string | null;
    private?: boolean;
    ref: string;
    commit: string | null;
    runtime: string;
    framework: string | null;
    runtimeVersion: string | null;
    packageManager: string | null;
    port: number;
    portSource: string;
    hasDockerfile: boolean;
    hasBuildScript: boolean;
    startCommand: string | null;
    databases: string[];
    dependencies: string[];
    envKeys: string[];
    monorepo: boolean;
    rootFiles: string[];
    description: string;
}

export interface BundleFile {
    path: string;
    content: string;
    language: 'dockerfile' | 'hcl' | 'yaml' | 'text';
    origin: 'generated' | 'repository';
}

export interface Bundle {
    files: BundleFile[];
    dockerfile: { origin: 'generated' | 'repository' | 'missing'; reason?: string };
    infraDir: string | null;
    image: string;
    notes: string[];
}

export interface CostLine {
    service: string;
    sku: string;
    monthlyUsd: number;
    source: 'live' | 'estimate';
    notes: string;
}

export interface CostReport {
    provider: Provider;
    environment: string;
    lines: CostLine[];
    monthlyUsd: number;
    excluded: string[];
    budgetUsd: number;
    withinBudget: boolean | null;
    generatedAt: string;
}

export interface DeploymentSummary {
    id: string;
    deployId: string;
    projectName: string;
    githubRepo: string | null;
    githubBranch: string | null;
    /** folder of the repository that is built; null is the root */
    repoDirectory: string | null;
    commit: string | null;
    status: DeployStatus;
    provider: Provider;
    region: string;
    environment: string;
    budget: number;
    cost: number;
    duration: number;
    release: { status: ReleaseState['status']; url: string | null; image: string | null } | null;
    error: string | null;
    stage: StageId | null;
    createdAt: string;
    completedAt: string | null;
}

export interface Deployment extends Omit<DeploymentSummary, 'release' | 'stage'> {
    analysis: RepoAnalysis | null;
    bundle: Bundle | null;
    pipeline: Stage[] | null;
    costReport: CostReport | null;
    release: ReleaseState | null;
    approvedBy: string | null;
    approvedAt: string | null;
    active: boolean;
    needsApproval: boolean;
}

export interface Target {
    provider: Provider;
    name: string;
    runtime: string;
    regions: string[];
    localApply: boolean;
}

export interface Targets {
    targets: Target[];
    environments: string[];
    provisioning: 'disabled' | 'localstack';
    runner: 'runner' | 'none';
}

export interface ContainerInfo {
    running: boolean;
    status: string;
    startedAt: string;
    memBytes: number;
    nanoCpus: number;
    image?: string;
    restartCount?: number;
    exitCode?: number;
    oomKilled?: boolean;
    platform?: 'docker' | 'kubernetes';
    namespace?: string;
    pods?: Array<{ name: string; phase: string; ready: boolean; restarts: number }>;
}

export interface ProbeResult {
    reachable: boolean;
    status: number | null;
    ms: number;
    error?: string;
}

export interface IncidentAction {
    action: string;
    executed: boolean;
    ok: boolean | null;
    summary: string;
    at: string;
}

export interface Incident {
    id: string;
    title: string;
    description: string | null;
    severity: 'critical' | 'high' | 'medium' | 'low';
    status: 'active' | 'investigating' | 'resolved';
    source: 'manual' | 'watcher' | 'prometheus' | 'webhook';
    deployId: string | null;
    actions: IncidentAction[] | null;
    resolution: string | null;
    createdAt: string;
    resolvedAt: string | null;
}

export interface IncidentStats {
    active: number;
    investigating: number;
    resolved: number;
    total: number;
    autoResolved: number;
    mttrMinutes: number | null;
}

export interface Agent {
    id: AgentId;
    name: string;
    duty: string;
    stages: StageId[];
    tools: string[];
    enabled: boolean;
    configuredModel: string | null;
    model: string | null;
    provider: string | null;
    customPrompt: string | null;
    month: { calls: number; inputTokens: number; outputTokens: number; costUsd: number };
    runs: { completed: number; failed: number };
    lastRun: { id: string; task: string; status: string; createdAt: string } | null;
    keys: { gemini: boolean; anthropic: boolean; openai: boolean; ollama: boolean };
}

export interface AgentStep {
    n: number;
    thought: string;
    tool?: string;
    input?: unknown;
    observation?: string;
    answer?: string;
    error?: string;
}

export interface AgentExecution {
    id: string;
    agentId: AgentId;
    task: string;
    status: 'running' | 'completed' | 'failed';
    result: string | null;
    steps: AgentStep[];
    toolCalls: Array<{ tool: string; ok: boolean; ms: number }>;
    durationMs: number | null;
    createdAt: string;
    completedAt: string | null;
}

export interface ModelInfo {
    id: string;
    name: string;
    provider: 'gemini' | 'anthropic' | 'openai' | 'ollama';
    note?: string;
}

export interface Stats {
    deployments: number;
    deploymentsThisMonth: number;
    running: number;
    awaitingApproval: number;
    succeeded: number;
    failed: number;
    successRate: number | null;
    liveReleases: number;
    unhealthyReleases: number;
    plannedMonthlyUsd: number;
    openIncidents: number;
    medianDurationSeconds: number | null;
}

export interface Activity {
    id: string;
    text: string;
    type: string;
    deployId: string | null;
    agentId: string | null;
    createdAt: string;
}

export interface FinopsOverview {
    plannedMonthlyUsd: number;
    overBudget: number;
    byProvider: Array<{ provider: Provider; deployments: number; monthlyUsd: number }>;
    deployments: Array<{
        deployId: string;
        projectName: string;
        provider: Provider;
        region: string;
        environment: string;
        status: DeployStatus;
        budget: number;
        monthlyUsd: number;
        withinBudget: boolean | null;
        liveLines: number;
        lines: CostLine[];
        excluded: string[];
        pricedAt: string;
    }>;
    /** keySet: Google Cloud only, whose catalog needs GCP_PRICING_API_KEY */
    pricing: Record<'aws' | 'azure' | 'gcp', { enabled: boolean; live: boolean; region: string | null; fetchedAt: string | null; keySet?: boolean }>;
    agents: { tokens: number; costUsd: number; budgetTokens: number };
}

export interface Usage {
    plan: string;
    deploysThisMonth: number;
    deployLimit: number;
    tokenBudget: number;
}
