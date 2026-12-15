const API_BASE = process.env.NEXT_PUBLIC_API_URL || '/api';

class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
        super(message);
        this.status = status;
        this.name = 'ApiError';
    }
}

async function request(url: string, options: RequestInit = {}) {
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;

    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(options.headers as Record<string, string> || {}),
    };

    if (token) {
        headers['Authorization'] = `Bearer ${token}`;
    }

    let res: Response;
    try {
        res = await fetch(`${API_BASE}${url}`, { ...options, headers });
    } catch (err) {
        throw new ApiError('Network error — server unreachable', 0);
    }

    if (res.status === 401) {
        if (typeof window !== 'undefined') {
            localStorage.removeItem('token');
            localStorage.removeItem('user');
            window.location.href = '/login';
        }
        throw new ApiError('Session expired', 401);
    }

    if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new ApiError(data.message || data.error || `Request failed: ${res.status}`, res.status);
    }

    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
        return res.json();
    }
    return res.text();
}

export const api = {
    // Auth
    register: (data: { email: string; password: string; name: string }) =>
        request('/auth/register', { method: 'POST', body: JSON.stringify(data) }),

    login: (data: { email: string; password: string; totpCode?: string }) =>
        request('/auth/login', { method: 'POST', body: JSON.stringify(data) }),

    getMe: () => request('/auth/me'),

    updateProfile: (data: { name?: string; company?: string }) =>
        request('/auth/profile', { method: 'PUT', body: JSON.stringify(data) }),

    upgradePlan: (plan: string) =>
        request('/auth/plan', { method: 'PUT', body: JSON.stringify({ plan }) }),

    changePassword: (currentPassword: string, newPassword: string) =>
        request('/auth/change-password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) }),

    exportData: () => request('/auth/export'),

    deleteAccount: () => request('/auth/account', { method: 'DELETE' }),

    // Stats & Activities
    getStats: () => request('/stats'),
    getActivities: () => request('/activities'),
    getRecentLogs: () => request('/logs/recent'),

    // Agents
    getAgents: () => request('/agents'),
    getAgent: (id: string) => request(`/agents/${id}`),
    getAgentTools: () => request('/agents/tools'),
    runAgentBenchmark: () => request('/agents/benchmark'),
    triggerAgent: (id: string, task?: string, deploymentId?: string, context?: Record<string, any>) =>
        request(`/agents/${id}/trigger`, { method: 'POST', body: JSON.stringify({ task, deploymentId, context }) }),
    invokeAgentTool: (id: string, tool: string, input?: Record<string, any>) =>
        request(`/agents/${id}/invoke-tool`, { method: 'POST', body: JSON.stringify({ tool, input }) }),
    completeAgent: (id: string, output?: string, success?: boolean) =>
        request(`/agents/${id}/complete`, { method: 'POST', body: JSON.stringify({ output, success }) }),
    getAgentRuntimeProfile: () => request('/agents/runtime-profile'),
    registerCustomAgent: (data: {
        name: string;
        role: string;
        description: string;
        emoji?: string;
        color?: string;
        capabilities?: string[];
        mcpServers?: string[];
        customPrompt?: string;
        model?: string;
    }) => request('/agents/custom', { method: 'POST', body: JSON.stringify(data) }),
    deleteCustomAgent: (id: string) => request(`/agents/custom/${id}`, { method: 'DELETE' }),
    getRecentAgentExecutions: (params?: { agentId?: string; deploymentId?: string; limit?: number }) => {
        const qs = new URLSearchParams();
        if (params?.agentId) qs.set('agentId', params.agentId);
        if (params?.deploymentId) qs.set('deploymentId', params.deploymentId);
        if (params?.limit) qs.set('limit', String(params.limit));
        const suffix = qs.toString() ? `?${qs.toString()}` : '';
        return request(`/agents/executions/recent${suffix}`);
    },

    // Deployments
    deploy: (data: { projectName: string; region?: string; environment?: string; budget?: number; sourceType?: string; sourceValue?: string; githubRepo?: string; githubBranch?: string }) =>
        request('/deploy', { method: 'POST', body: JSON.stringify(data) }),
    getDeployments: (limit?: number) => request(`/deployments?limit=${limit || 20}`),
    getDeployment: (id: string) => request(`/deployments/${id}`),
    stopDeployment: (id: string) => request(`/deployments/${id}/stop`, { method: 'POST' }),
    deleteDeployment: (id: string) => request(`/deployments/${id}`, { method: 'DELETE' }),
    spinUpLiveContainer: (id: string) => request(`/deployments/${id}/live-container`, { method: 'POST' }),
    getContainerStatus: (id: string) => request(`/deployments/${id}/container-status`),
    stopLiveContainer: (id: string) => request(`/deployments/${id}/stop-container`, { method: 'POST' }),
    getDeploymentArtifacts: (id: string) => request(`/deployments/${id}/artifacts`),
    getDeploymentPlanDiff: (id: string) => request(`/deployments/${id}/plan-diff`),
    getReleaseHistory: (id: string) => request(`/deployments/${id}/releases`),
    mutateDeploymentByNaturalLanguage: (
        id: string,
        prompt: string,
        options?: { apply?: boolean; confirm?: string },
    ) =>
        request(`/deployments/${id}/nl-mutate`, {
            method: 'POST',
            body: JSON.stringify({ prompt, ...options }),
        }),
    createGithubSetupPr: (id: string) => request(`/deployments/${id}/github-pr`, { method: 'POST' }),
    getCloudProviders: () => request('/deployments/providers'),
    destroyDeployment: (id: string) => request(`/deployments/${id}/destroy`, { method: 'POST' }),
    redeployDeployment: (id: string) => request(`/deployments/${id}/redeploy`, { method: 'POST' }),
    promoteDeployment: (id: string, targetEnvironment?: string) =>
        request(`/deployments/${id}/promote`, { method: 'POST', body: JSON.stringify({ targetEnvironment }) }),
    rollbackDeployment: (id: string) => request(`/deployments/${id}/rollback`, { method: 'POST' }),
    getContainerStats: (id: string) => request(`/deployments/${id}/container-stats`),
    chatWithContainer: (id: string, message: string) =>
        request(`/deployments/${id}/chat`, { method: 'POST', body: JSON.stringify({ message }) }),

    // FinOps
    getFinOps: () => request('/finops'),
    getFinOpsOpa: () => request('/finops/opa-evaluate'),
    applyFinOpsOptimization: (id: string) => request(`/finops/optimize/${id}`, { method: 'POST' }),

    // Incidents
    getIncidents: (limit?: number) => request(`/incidents?limit=${limit || 20}`),
    getIncidentStats: () => request('/incidents/stats'),
    getIncidentRunbooks: () => request('/incidents/runbooks'),
    getIncidentSaavTimeline: (id: string) => request(`/incidents/${id}/saav-timeline`),
    triggerCloudAlarmWebhook: (provider: string, payload: any) =>
        request(`/incidents/webhook/${provider}`, { method: 'POST', body: JSON.stringify(payload) }),
    resolveIncident: (id: string, resolution?: string) =>
        request(`/incidents/${id}/resolve`, { method: 'POST', body: JSON.stringify({ resolution }) }),
    autoHealIncident: (id: string) =>
        request(`/incidents/${id}/auto-heal`, { method: 'POST' }),
    simulateIncident: () =>
        request('/incidents/simulate', { method: 'POST' }),
    createIncident: (title: string, description?: string, severity?: string) =>
        request('/incidents', { method: 'POST', body: JSON.stringify({ title, description, severity }) }),

    // Settings
    getModels: () => request('/settings/models'),
    getAgentModels: () => request('/settings/agent-models'),
    updateAgentModel: (agentId: string, data: any) =>
        request(`/settings/agent-models/${agentId}`, { method: 'PUT', body: JSON.stringify(data) }),
    getApiKeys: () => request('/settings/api-keys'),
    createApiKey: (data: { provider: string; key: string; label?: string }) =>
        request('/settings/api-keys', { method: 'POST', body: JSON.stringify(data) }),
    deleteApiKey: (id: string) =>
        request(`/settings/api-keys/${id}`, { method: 'DELETE' }),
    getUsage: () => request('/settings/usage'),

    // GitHub Integration
    github: {
        getOAuthUrl: () => request('/github/oauth-url'),
        getStatus: () => request('/github/status'),
        connect: (data: { username?: string; token?: string }) =>
            request('/github/connect', { method: 'POST', body: JSON.stringify(data) }),
        listRepos: (search?: string) => request(`/github/repos${search ? `?search=${encodeURIComponent(search)}` : ''}`),
        disconnect: () => request('/github/disconnect', { method: 'DELETE' }),
    },

    // Cost Monitor
    cost: {
        getTiers: () => request('/cost/tiers'),
        getFreeTier: () => request('/cost/free-tier'),
        getEstimates: () => request('/cost/estimates'),
        getUsage: () => request('/cost/usage'),
        getMetrics: () => request('/cost/metrics'),
        getSuggestions: () => request('/cost/suggestions'),
        getScalingHistory: () => request('/cost/scaling/history'),
        getTraces: () => request('/cost/traces'),
        scale: (action: string) => request('/cost/scale', { method: 'POST', body: JSON.stringify({ action }) }),
    },

    // Agent executions
    getAgentExecutions: (agentId: string, limit?: number) =>
        request(`/agents/${agentId}/executions?limit=${limit || 10}`),
    getAgentExecutionSteps: (agentId: string, execId: string) =>
        request(`/agents/${agentId}/executions/${execId}`),

    // Errors
    getErrors: (count?: number) => request(`/errors?count=${count || 20}`),
    clearErrors: () => request('/errors', { method: 'DELETE' }),

    // Token Usage
    getTokenUsage: () => request('/token-usage'),

    // Tenants / Team / Audit Logs / RBAC
    tenant: {
        getMe: () => request('/tenants/me'),
        getMembers: (orgId: string) => request(`/tenants/${orgId}/members`),
        invite: (orgId: string, emailOrUserId: string, role: string) =>
            request(`/tenants/${orgId}/members`, { method: 'POST', body: JSON.stringify({ email: emailOrUserId, userId: emailOrUserId, role }) }),
        remove: (orgId: string, userId: string) =>
            request(`/tenants/${orgId}/members/${userId}`, { method: 'DELETE' }),
        getRbacMatrix: () => request('/tenants/rbac-matrix'),
        getAuditLogs: (limit = 30) => request(`/tenants/audit-logs?limit=${limit}`),
        exportAuditLogs: (format: 'json' | 'csv' = 'csv') => request(`/tenants/audit-logs/export?format=${format}`),
    },

    // Billing
    billing: {
        getPlans: () => request('/billing/plans'),
        getInvoices: () => request('/billing/invoices'),
        checkout: (plan: string, returnUrl: string) =>
            request('/billing/checkout', { method: 'POST', body: JSON.stringify({ plan, returnUrl }) }),
        portal: (returnUrl: string) =>
            request('/billing/portal', { method: 'POST', body: JSON.stringify({ returnUrl }) }),
    },

    // Enterprise SSO & 2FA
    ssoAnd2FA: {
        getProviders: () => request('/auth/sso-providers'),
        get2FAStatus: () => request('/auth/2fa/status'),
        setup2FA: () => request('/auth/2fa/setup', { method: 'POST' }),
        verify2FA: (code: string) => request('/auth/2fa/verify', { method: 'POST', body: JSON.stringify({ code }) }),
        disable2FA: (code: string) => request('/auth/2fa/disable', { method: 'POST', body: JSON.stringify({ code }) }),
    },

    // kagent / K8s status
    kagent: {
        getStatus: () => request('/kagent/status'),
    },

    // Notification channels
    notifications: {
        list: () => request('/notifications/channels'),
        create: (body: { name: string; type: string; config: Record<string, string>; enabledOn?: string[] }) =>
            request('/notifications/channels', { method: 'POST', body: JSON.stringify(body) }),
        update: (id: string, patch: Partial<{ name: string; enabled: boolean; enabledOn: string[] }>) =>
            request(`/notifications/channels/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
        delete: (id: string) =>
            request(`/notifications/channels/${id}`, { method: 'DELETE' }),
        test: (id: string) =>
            request(`/notifications/channels/${id}/test`, { method: 'POST' }),
    },
};


