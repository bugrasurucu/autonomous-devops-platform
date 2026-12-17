export function ago(iso: string | null | undefined): string {
    if (!iso) return '';
    const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    if (s < 86400 * 30) return `${Math.round(s / 86400)} d ago`;
    return new Date(iso).toLocaleDateString();
}

export function duration(seconds: number | null | undefined): string {
    if (seconds === null || seconds === undefined) return '';
    if (seconds < 60) return `${Math.round(seconds)}s`;
    const m = Math.floor(seconds / 60);
    const s = Math.round(seconds % 60);
    return m < 60 ? `${m}m ${s.toString().padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function between(start?: string, end?: string): string {
    if (!start) return '';
    const ms = (end ? new Date(end).getTime() : Date.now()) - new Date(start).getTime();
    return ms < 1000 ? `${ms} ms` : duration(ms / 1000);
}

export const usd = (n: number | null | undefined, digits = 2) =>
    n === null || n === undefined ? '' : `$${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

export const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export const providerName: Record<string, string> = { aws: 'AWS', gcp: 'Google Cloud', azure: 'Azure', kubernetes: 'Kubernetes' };

export const agentName: Record<string, string> = {
    'bootstrap-agent': 'Analyst',
    'infra-agent': 'Infrastructure',
    'pipeline-agent': 'Delivery',
    'finops-agent': 'Cost',
    'sre-agent': 'Reliability',
};

/** "owner/name" for GitHub, the host and path for the others. */
export function repoLabel(repo: string | null | undefined): string {
    if (!repo) return 'no repository';
    return repo.replace(/^https:\/\//, '');
}
