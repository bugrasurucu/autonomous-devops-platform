'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import CommandPalette from '@/components/CommandPalette';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Icon, type IconName } from '@/components/Icon';
import { Wordmark } from '@/components/Logo';
import { useToast } from '@/components/Toast';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { LiveProvider, useLive, useLiveEvent } from '@/lib/live';
import { useTheme } from '@/lib/theme-context';

const NAV: Array<{ group?: string; items: Array<{ href: string; label: string; icon: IconName; count?: 'approvals' | 'incidents' }> }> = [
    {
        items: [
            { href: '/dashboard', label: 'Overview', icon: 'chart' },
            { href: '/dashboard/deployments', label: 'Deployments', icon: 'deploy', count: 'approvals' },
            { href: '/dashboard/incidents', label: 'Incidents', icon: 'siren', count: 'incidents' },
            { href: '/dashboard/agents', label: 'Agents', icon: 'agent' },
            { href: '/dashboard/costs', label: 'Costs', icon: 'cost' },
        ],
    },
    {
        group: 'Account',
        items: [
            { href: '/dashboard/settings', label: 'Settings', icon: 'settings' },
            { href: '/dashboard/audit', label: 'Audit log', icon: 'doc' },
            { href: '/dashboard/billing', label: 'Plan and billing', icon: 'card' },
        ],
    },
    {
        group: 'Help',
        items: [{ href: '/docs', label: 'Documentation', icon: 'book' }],
    },
];

function isActive(pathname: string, href: string) {
    return href === '/dashboard' ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
}

function Shell({ children }: { children: React.ReactNode }) {
    const { user, logout } = useAuth();
    const pathname = usePathname();
    const router = useRouter();
    const { connected } = useLive();
    const { resolvedTheme, setTheme } = useTheme();
    const toast = useToast();
    const [open, setOpen] = useState(false);
    const [counts, setCounts] = useState({ approvals: 0, incidents: 0 });

    const refreshCounts = useCallback(() => {
        api.getStats()
            .then((s) => setCounts({ approvals: s.awaitingApproval, incidents: s.openIncidents }))
            .catch(() => undefined);
    }, []);
    useEffect(refreshCounts, [refreshCounts]);

    useLiveEvent(['DEPLOYMENT_UPDATED', 'INCIDENT_CREATED', 'INCIDENT_RESOLVED'], refreshCounts);
    useLiveEvent('INCIDENT_CREATED', (p) => toast.warning('Incident opened', p?.title));
    useLiveEvent('INCIDENT_RESOLVED', (p) => toast.success('Incident resolved', p?.resolution ?? p?.title));
    useLiveEvent('DEPLOY_COMPLETED', (p) => p?.status === 'success' && toast.success('Pipeline finished', p.deployId));

    return (
        <div className="shell">
            <div className="scrim" data-open={open} onClick={() => setOpen(false)} />
            <nav className="sidebar" data-open={open} aria-label="Main">
                <Link href="/dashboard" className="sidebar-brand">
                    <Wordmark size={22} />
                </Link>
                {NAV.map((g, i) => (
                    <div key={i}>
                        {g.group && <div className="nav-group">{g.group}</div>}
                        {g.items.map((item) => {
                            const n = item.count ? counts[item.count] : 0;
                            return (
                                <Link key={item.href} href={item.href} className="nav-link" aria-current={isActive(pathname, item.href) ? 'page' : undefined} onClick={() => setOpen(false)}>
                                    <Icon name={item.icon} size={16} />
                                    {item.label}
                                    {n > 0 && (
                                        <span className="nav-count" aria-label={`${n} waiting`}>
                                            {n}
                                        </span>
                                    )}
                                </Link>
                            );
                        })}
                    </div>
                ))}
                <div style={{ marginTop: 'auto', padding: '14px 10px 4px', borderTop: '1px solid var(--border-color)' }}>
                    <div className="small" style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {user?.name || user?.email}
                    </div>
                    <div className="small muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {user?.email} ({user?.plan} plan)
                    </div>
                    <button
                        className="nav-link"
                        style={{ width: '100%', background: 'none', border: 0, marginTop: 8, padding: '6px 0', cursor: 'pointer' }}
                        onClick={() => {
                            logout();
                            router.replace('/login');
                        }}
                    >
                        <Icon name="logout" size={16} /> Sign out
                    </button>
                </div>
            </nav>
            <div style={{ minWidth: 0 }}>
                <div className="topbar">
                    <button className="icon-btn menu-btn" onClick={() => setOpen(true)} aria-label="Open navigation">
                        <Icon name="menu" size={16} />
                    </button>
                    <CommandPalette />
                    <div style={{ marginLeft: 'auto' }} className="row">
                        <span className="small muted row" title={connected ? 'Live updates are on' : 'Reconnecting for live updates'}>
                            <span className={`status-dot ${connected ? 'active' : 'idle'}`} />
                            <span className="hide-sm">{connected ? 'Live' : 'Offline'}</span>
                        </span>
                        <button
                            className="icon-btn"
                            onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
                            aria-label={`Use the ${resolvedTheme === 'dark' ? 'light' : 'dark'} theme`}
                        >
                            <Icon name={resolvedTheme === 'dark' ? 'sun' : 'moon'} size={16} />
                        </button>
                    </div>
                </div>
                <main className="main" id="main">
                    <ErrorBoundary>{children}</ErrorBoundary>
                </main>
            </div>
        </div>
    );
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
    const { user, token, loading } = useAuth();
    const router = useRouter();

    useEffect(() => {
        if (!loading && !user) router.replace('/login');
    }, [loading, user, router]);

    if (loading || !user) {
        return (
            <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }} role="status" aria-label="Loading">
                <span className="orbit-loader" />
            </div>
        );
    }
    return (
        <LiveProvider token={token}>
            <Shell>{children}</Shell>
        </LiveProvider>
    );
}
