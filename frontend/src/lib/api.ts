import type {
    Activity,
    Agent,
    AgentExecution,
    ContainerInfo,
    Deployment,
    DeploymentSummary,
    FinopsOverview,
    Incident,
    IncidentStats,
    ModelInfo,
    ProbeResult,
    Provider,
    ReleaseState,
    Stats,
    Targets,
    Variables,
    Usage,
} from './types';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || '/api';

export class ApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
        this.name = 'ApiError';
    }
}

async function request<T = any>(url: string, options: RequestInit = {}): Promise<T> {
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...((options.headers as Record<string, string>) || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;

    let res: Response;
    try {
        res = await fetch(`${API_BASE}${url}`, { ...options, headers });
    } catch {
        throw new ApiError('The API is not reachable. Is the backend running?', 0);
    }
    if (res.status === 401 && !url.startsWith('/auth/login')) {
        if (typeof window !== 'undefined') {
            localStorage.removeItem('token');
            localStorage.removeItem('user');
            // outside React here; a full load also drops every cached page of the ended session
            // eslint-disable-next-line @next/next/no-location-assign-relative-destination
            window.location.assign('/login');
        }
        throw new ApiError('Your session has ended. Sign in again.', 401);
    }
    if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const message = Array.isArray(data.message) ? data.message.join('; ') : data.message || data.error || `Request failed (${res.status})`;
        throw new ApiError(message, res.status);
    }
    const ct = res.headers.get('content-type') || '';
    return (ct.includes('application/json') ? res.json() : res.text()) as Promise<T>;
}

const post = <T = any>(url: string, body?: unknown) => request<T>(url, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

export interface NewDeployment {
    projectName?: string;
    repo: string;
    branch?: string;
    /** a folder of the repository, for one service of a monorepo */
    directory?: string;
    provider: Provider;
    region?: string;
    environment: string;
    budget: number;
}

export const api = {
    // Account
    register: (data: { email: string; password: string; name: string }) => post('/auth/register', data),
    login: (data: { email: string; password: string; totpCode?: string }) => post('/auth/login', data),
    getMe: () => request('/auth/me'),
    updateProfile: (data: { name?: string; company?: string }) => request('/auth/profile', { method: 'PUT', body: JSON.stringify(data) }),
    upgradePlan: (plan: string) => request('/auth/plan', { method: 'PUT', body: JSON.stringify({ plan }) }),
    changePassword: (currentPassword: string, newPassword: string) => post('/auth/change-password', { currentPassword, newPassword }),
    exportData: () => request('/auth/export'),
    deleteAccount: () => request('/auth/account', { method: 'DELETE' }),
    twoFactor: {
        status: () => request<{ enabled: boolean }>('/auth/2fa/status'),
        setup: () => post<{ secret: string; otpauthUri: string; recoveryCodes: string[] }>('/auth/2fa/setup'),
        verify: (code: string) => post('/auth/2fa/verify', { code }),
        disable: (code: string) => post('/auth/2fa/disable', { code }),
    },

    // Overview
    getStats: () => request<Stats>('/stats'),
    getActivities: (limit = 30) => request<Activity[]>(`/activities?limit=${limit}`),

    // Deployments
    deployments: {
        targets: () => request<Targets>('/deployments/targets'),
        list: (limit = 50) => request<DeploymentSummary[]>(`/deployments?limit=${limit}`),
        get: (id: string) => request<Deployment>(`/deployments/${id}`),
        create: (data: NewDeployment) => post<{ deployId: string }>('/deployments', data),
        status: (id: string) => request<{ release: ReleaseState | null; container: ContainerInfo | null; probe: ProbeResult | null }>(`/deployments/${id}/status`),
        logs: (id: string, tail = 120) => request<{ lines: string[] }>(`/deployments/${id}/logs?tail=${tail}`),
        compare: (id: string) => request<Array<{ provider: Provider; monthlyUsd: number; live: boolean }>>(`/deployments/${id}/compare`),
        variables: (id: string) => request<Variables>(`/deployments/${id}/variables`),
        saveVariables: (id: string, variables: Array<{ name: string; value: string }>) =>
            request<Variables>(`/deployments/${id}/variables`, { method: 'PUT', body: JSON.stringify({ variables }) }),
        removeVariable: (id: string, name: string) => request<Variables>(`/deployments/${id}/variables/${encodeURIComponent(name)}`, { method: 'DELETE' }),
        approve: (id: string) => post(`/deployments/${id}/approve`),
        reject: (id: string, reason?: string) => post(`/deployments/${id}/reject`, { reason }),
        rerun: (id: string) => post(`/deployments/${id}/rerun`),
        rollback: (id: string, image?: string) => post<{ ok: boolean; summary: string }>(`/deployments/${id}/rollback`, { image }),
        restart: (id: string) => post<{ ok: boolean | null; summary: string }>(`/deployments/${id}/restart`),
        stop: (id: string) => post(`/deployments/${id}/stop`),
        pullRequest: (id: string) => post<{ url: string; number: number; branch: string }>(`/deployments/${id}/pull-request`),
        destroy: (id: string) => post<{ results: Array<{ step: string; summary: string }> }>(`/deployments/${id}/destroy`),
        remove: (id: string) => request(`/deployments/${id}`, { method: 'DELETE' }),
    },

    // Incidents
    incidents: {
        list: (status?: string, limit = 50) => request<Incident[]>(`/incidents?limit=${limit}${status ? `&status=${status}` : ''}`),
        stats: () => request<IncidentStats>('/incidents/stats'),
        create: (data: { title: string; description?: string; severity?: string; deployId?: string }) => post<Incident>('/incidents', data),
        check: () => post<Array<{ deployId: string; ok: boolean; failures: number }>>('/incidents/check'),
        resolve: (id: string, resolution?: string) => post<Incident>(`/incidents/${id}/resolve`, { resolution }),
        remediate: (id: string) => post<Incident>(`/incidents/${id}/remediate`),
        webhook: () => request<{ path: string }>('/incidents/webhook'),
    },

    // Agents
    agents: {
        list: () => request<Agent[]>('/agents'),
        tools: () => request<Array<{ name: string; description: string; needsDeployment: boolean; agents: string[] }>>('/agents/tools'),
        models: () => request<ModelInfo[]>('/agents/models'),
        executions: (agentId?: string, limit = 20) => request<AgentExecution[]>(`/agents/executions?limit=${limit}${agentId ? `&agentId=${agentId}` : ''}`),
        run: (id: string, task: string, deployId?: string) => post<AgentExecution>(`/agents/${id}/run`, { task, deployId }),
        configure: (agentId: string, data: { model?: string; customPrompt?: string; enabled?: boolean }) =>
            request(`/settings/agent-models/${agentId}`, { method: 'PUT', body: JSON.stringify(data) }),
    },

    // Costs
    finops: {
        overview: () => request<FinopsOverview>('/finops'),
        compare: (environment: string, postgres: boolean) =>
            request<Array<{ provider: Provider; monthlyUsd: number; live: boolean }>>(`/finops/compare?environment=${environment}&postgres=${postgres}`),
    },
    tokenUsage: () =>
        request<{
            monthlyBudgetTokens: number;
            usedTokens: number;
            costUsd: number;
            byAgent: Array<{ agentId: string; _sum: { inputTokens: number | null; outputTokens: number | null; costUsd: number | null } }>;
            byModel: Array<{ model: string; _sum: { inputTokens: number | null; outputTokens: number | null; costUsd: number | null } }>;
            timeline: Array<{ bucket: string; tokens: number }>;
        }>('/token-usage'),

    // Settings
    settings: {
        apiKeys: () => request<Array<{ id: string; provider: string; label: string | null; maskedKey: string; createdAt: string }>>('/settings/api-keys'),
        createApiKey: (data: { provider: string; key: string; label?: string }) => post('/settings/api-keys', data),
        deleteApiKey: (id: string) => request(`/settings/api-keys/${id}`, { method: 'DELETE' }),
        usage: () => request<Usage>('/settings/usage'),
    },

    cloud: {
        overview: () =>
            request<{
                /** null when this server is not set up to reach AWS accounts */
                issuer: string | null;
                subjects: Record<string, string>;
                connections: Array<{ environment: string; account: string; roleArn: string; stateBucket: string; stateRegion: string; verifiedAt: string | null }>;
            }>('/cloud'),
        save: (environment: string, data: { roleArn: string; stateBucket: string; stateRegion: string }) => request(`/cloud/${environment}`, { method: 'PUT', body: JSON.stringify(data) }),
        remove: (environment: string) => request(`/cloud/${environment}`, { method: 'DELETE' }),
    },

    github: {
        oauthUrl: () => request<{ url: string; configured?: boolean }>('/github/oauth-url'),
        status: () => request<{ connected: boolean; username?: string | null }>('/github/status'),
        connect: (data: { username?: string; token?: string }) => post<{ connected: boolean; username: string }>('/github/connect', data),
        repos: (search?: string) => request<Array<{ fullName: string; name: string; private: boolean; defaultBranch?: string; language?: string | null; updatedAt?: string }>>(`/github/repos${search ? `?search=${encodeURIComponent(search)}` : ''}`),
        disconnect: () => request('/github/disconnect', { method: 'DELETE' }),
    },

    tenant: {
        getMe: () => request<{ id: string; name: string; plan: string; monthlyTokenBudget: number; createdAt: string }>('/tenants/me'),
        getAuditLogs: (limit = 100) => request<Array<{ id: string; action: string; resource: string; metadata: string | null; ipAddress: string | null; createdAt: string }>>(`/tenants/audit-logs?limit=${limit}`),
        exportAuditLogs: (format: 'json' | 'csv' = 'csv') => request<string>(`/tenants/audit-logs/export?format=${format}`),
    },

    billing: {
        getPlans: () => request('/billing/plans'),
        getInvoices: () => request('/billing/invoices'),
        checkout: (plan: string, returnUrl: string) => post('/billing/checkout', { plan, returnUrl }),
        portal: (returnUrl: string) => post('/billing/portal', { returnUrl }),
    },

    notifications: {
        list: () => request<Array<{ id: string; name: string; type: string; target: string; enabledOn: string[]; enabled: boolean; createdAt: string }>>('/notifications/channels'),
        create: (body: { name: string; type: string; config: Record<string, string>; enabledOn?: string[] }) => post('/notifications/channels', body),
        update: (id: string, patch: Partial<{ name: string; enabled: boolean; enabledOn: string[] }>) =>
            request(`/notifications/channels/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
        delete: (id: string) => request(`/notifications/channels/${id}`, { method: 'DELETE' }),
        test: (id: string) => post<{ ok: boolean; message: string }>(`/notifications/channels/${id}/test`),
    },
};
