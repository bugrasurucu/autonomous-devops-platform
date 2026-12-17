'use client';

import { useEffect, useState } from 'react';
import { Icon } from '@/components/Icon';
import { Wordmark } from '@/components/Logo';
import { useRouter, usePathname } from 'next/navigation';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { LoadingSpinner } from '@/components/LoadingSkeleton';
import { useToast } from '@/components/Toast';
import { useTheme } from '@/lib/theme-context';
import dynamic from 'next/dynamic';

const CommandPalette = dynamic(() => import('@/components/CommandPalette'), { ssr: false });

function ThemeToggle() {
    const { resolvedTheme, setTheme } = useTheme();
    return (
        <button
            onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
            style={{
                background: 'none', border: '1px solid var(--border-color)',
                borderRadius: 6, width: 34, height: 34, cursor: 'pointer',
                color: 'var(--text-secondary)', fontSize: 16,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                transition: 'all 0.2s',
            }}
            title={`Switch to ${resolvedTheme === 'dark' ? 'light' : 'dark'} mode`}
        >
            {resolvedTheme === 'dark' ? <Icon name="sun" size={16} /> : <Icon name="moon" size={16} />}
        </button>
    );
}

const NAV_ITEMS = [
    { href: '/dashboard', label: 'Dashboard', icon: <Icon name="chart" /> },
    { href: '/dashboard/deployments', label: 'Deployments', icon: <Icon name="rocket" /> },
    { href: '/dashboard/agents', label: 'Agents', icon: <Icon name="agent" /> },
    { href: '/dashboard/repositories', label: 'Repositories', icon: <Icon name="branch" /> },
    { href: '/dashboard/pipeline', label: 'Pipeline', icon: <Icon name="build" /> },
    { href: '/dashboard/finops', label: 'FinOps', icon: <Icon name="cost" /> },
    { href: '/dashboard/self-healing', label: 'Self-Healing', icon: <Icon name="refresh" /> },
    { href: '/dashboard/token-usage', label: 'Token Usage', icon: <Icon name="cpu" /> },
    { href: '/dashboard/team', label: 'Team', icon: <Icon name="users" /> },
    { href: '/dashboard/openapi', label: 'OpenAPI 3.1', icon: <Icon name="doc" /> },
    { href: '/dashboard/billing', label: 'Billing', icon: <Icon name="card" /> },
    { href: '/dashboard/settings', label: 'Settings', icon: <Icon name="settings" /> },
];


export default function DashboardLayout({ children }: { children: React.ReactNode }) {
    const { user, loading, logout } = useAuth();
    const router = useRouter();
    const pathname = usePathname();
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [kagentAvailable, setKagentAvailable] = useState<boolean | null>(null);
    const [activities, setActivities] = useState<any[]>([]);
    const [notifOpen, setNotifOpen] = useState(false);
    const [unreadCount, setUnreadCount] = useState(0);
    const { info } = useToast();

    useEffect(() => {
        api.kagent?.getStatus().then((s: any) => setKagentAvailable(s?.available ?? false)).catch(() => setKagentAvailable(false));
    }, []);

    // WebSocket connection for real-time notifications
    useEffect(() => {
        if (!user) return;
        
        let socket: any;
        let isConnected = false;
        
        const initSocket = async () => {
            const token = localStorage.getItem('token');
            if (!token) return;
            
            const { io } = await import('socket.io-client');
            const SOCKET_URL = process.env.NEXT_PUBLIC_API_URL?.replace('/api', '') || 'http://localhost:3001';
            
            socket = io(SOCKET_URL, {
                auth: { token },
                transports: ['websocket'],
                reconnection: true,
            });
            
            socket.on('connect', () => {
                isConnected = true;
                console.log('Notification socket connected');
            });
            
            socket.on('NEW_ACTIVITY', (activity: any) => {
                setActivities(prev => [activity, ...prev].slice(0, 8));
                setUnreadCount(prev => prev + 1);
                info('New Activity: ' + activity.text);
                
                // Desktop notification if supported and granted
                if ('Notification' in window && Notification.permission === 'granted') {
                    new Notification('Orbitron Mission Control', { body: activity.text });
                }
            });
            
            socket.on('NOTIFICATION_PUSH', (notification: any) => {
                setActivities(prev => [{ text: notification.message, color: '#d9a441', createdAt: new Date().toISOString() }, ...prev].slice(0, 8));
                setUnreadCount(prev => prev + 1);
                info(notification.message);
                
                if ('Notification' in window && Notification.permission === 'granted') {
                    new Notification('Orbitron Alert', { body: notification.message });
                }
            });
        };
        
        initSocket();
        
        // Request desktop notification permission
        if ('Notification' in window && Notification.permission === 'default') {
            Notification.requestPermission();
        }
        
        // Initial fetch
        const fetchActivities = async () => {
            try {
                const stats = await api.getStats();
                if (stats?.activities) {
                    setActivities(stats.activities.slice(0, 8));
                }
            } catch { }
        };
        fetchActivities();
        
        return () => {
            if (socket) socket.disconnect();
        };
    }, [user, info]);

    useEffect(() => {
        if (!loading && !user) {
            router.replace('/login');
        }
    }, [user, loading, router]);

    // Close sidebar on route change (mobile)
    useEffect(() => {
        setSidebarOpen(false);
    }, [pathname]);

    if (loading || !user) {
        return <LoadingSpinner text="Loading Orbitron..." />;
    }

    const sidebarContent = (
        <>
            {/* Logo */}
            <div style={{ padding: '18px 16px 14px', borderBottom: '1px solid var(--border-color)' }}>
                <div style={{ marginBottom: 12, color: 'var(--text-primary)' }}><Wordmark size={24} /></div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }} title="Whether agent reasoning runs on a real kagent cluster or is simulated">
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>kagent</span>
                    <span className={`stamp ${kagentAvailable === true ? 'real' : 'notrun'}`}>
                        {kagentAvailable === null ? 'CHECKING' : kagentAvailable ? 'LIVE' : 'SIMULATED'}
                    </span>
                </div>
            </div>
            {/* Nav */}
            <nav style={{ flex: 1, padding: '12px 10px', overflowY: 'auto' }}>
                {NAV_ITEMS.map((item) => {
                    const isActive = pathname === item.href || (item.href !== '/dashboard' && pathname.startsWith(item.href));
                    return (
                        <Link key={item.href} href={item.href} style={{
                            display: 'flex', alignItems: 'center', gap: 10,
                            padding: '9px 12px', borderRadius: 6, marginBottom: 2,
                            fontSize: 14, fontWeight: isActive ? 600 : 400,
                            color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                            background: isActive ? 'var(--bg-tertiary)' : 'transparent',
                            boxShadow: isActive ? 'inset 2px 0 0 var(--accent)' : 'none',
                            textDecoration: 'none', transition: 'background 0.12s',
                        }}>
                            <span style={{ fontSize: 16, width: 20, display: 'inline-flex', justifyContent: 'center' }}>{item.icon}</span>
                            {item.label}
                        </Link>
                    );
                })}
            </nav>

            {/* User */}
            <div style={{
                padding: '12px 14px', borderTop: '1px solid var(--border-color)',
                display: 'flex', alignItems: 'center', gap: 10,
            }}>
                <div style={{
                    width: 32, height: 32, borderRadius: 8,
                    background: '#a67c2e',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: 13, fontWeight: 700, color: 'white',
                }}>{user.name.charAt(0).toUpperCase()}</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {user.name}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', textTransform: 'capitalize' }}>
                        {user.plan} Plan
                    </div>
                </div>
                <button onClick={() => { logout(); router.push('/login'); }}
                    style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 16, padding: 4 }}
                    title="Sign out" aria-label="Sign out"><Icon name="logout" size={16} /></button>
            </div>
        </>
    );

    return (
        <div style={{ display: 'flex', height: '100vh', overflow: 'hidden' }}>
            {/* Mobile hamburger */}
            <button className="mobile-menu-btn" onClick={() => setSidebarOpen(!sidebarOpen)}
                style={{
                    position: 'fixed', top: 12, left: 12, zIndex: 200,
                    width: 40, height: 40, borderRadius: 10,
                    background: 'var(--bg-secondary)', border: '1px solid var(--border-color)',
                    color: '#fff', fontSize: 20, cursor: 'pointer',
                    display: 'none', alignItems: 'center', justifyContent: 'center',
                }}>
                {sidebarOpen ? <Icon name="close" size={20} /> : <Icon name="menu" size={20} />}
            </button>

            {/* Mobile overlay */}
            {sidebarOpen && (
                <div className="mobile-overlay" onClick={() => setSidebarOpen(false)} style={{
                    position: 'fixed', inset: 0, zIndex: 149,
                    background: 'rgba(0,0,0,0.6)', display: 'none',
                }} />
            )}

            {/* Sidebar - desktop */}
            <aside className="sidebar-desktop" style={{
                width: 240, background: 'var(--bg-secondary)',
                borderRight: '1px solid var(--border-color)',
                display: 'flex', flexDirection: 'column', flexShrink: 0,
            }}>
                {sidebarContent}
            </aside>

            {/* Sidebar - mobile */}
            <aside className="sidebar-mobile" style={{
                position: 'fixed', top: 0, left: sidebarOpen ? 0 : -260,
                width: 260, height: '100vh', zIndex: 150,
                background: 'var(--bg-secondary)', borderRight: '1px solid var(--border-color)',
                display: 'none', flexDirection: 'column',
                transition: 'left 0.3s ease',
            }}>
                {sidebarContent}
            </aside>

            {/* Main content */}
            <main style={{ flex: 1, overflow: 'auto', background: 'var(--bg-primary)', display: 'flex', flexDirection: 'column' }}>
                {/* Top bar */}
                <div style={{
                    padding: '12px 24px', borderBottom: '1px solid var(--border-color)',
                    display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 12,
                    background: 'var(--bg-secondary)',
                    flexShrink: 0,
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                        {/* Quick OpenAPI 3.1 Explorer Link */}
                        <Link
                            href="/dashboard/openapi"
                            style={{
                                padding: '6px 12px', borderRadius: 8, fontSize: 12, fontWeight: 700,
                                background: 'rgba(143, 163, 184,0.12)', border: '1px solid rgba(143, 163, 184,0.3)',
                                color: '#8fa3b8', textDecoration: 'none', display: 'flex', alignItems: 'center', gap: 6,
                            }}
                        >
                            <Icon name="doc" /> OpenAPI 3.1
                        </Link>

                        {/* Command Palette Trigger */}
                        <button
                            onClick={() => window.dispatchEvent(new CustomEvent('open-command-palette'))}
                            style={{
                                padding: '6px 12px', borderRadius: 8, fontSize: 12, fontWeight: 600,
                                background: 'rgba(212, 162, 74,0.1)', border: '1px solid rgba(212, 162, 74,0.25)',
                                color: '#d4a24a', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6,
                            }}
                        >
                            <span>⌘K</span>
                            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Search</span>
                        </button>

                        {/* Theme Toggle */}
                        <ThemeToggle />

                        {/* Notification Bell */}
                        <div style={{ position: 'relative' }}>
                            <button
                            onClick={() => { setNotifOpen(o => !o); setUnreadCount(0); }}
                            style={{
                                background: 'none', border: '1px solid var(--border-color)',
                                borderRadius: 6, width: 34, height: 34, cursor: 'pointer',
                                color: 'var(--text-secondary)', fontSize: 16,
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                position: 'relative', transition: 'border-color 0.2s',
                            }}
                        >
                            <Icon name="bell" />
                            {unreadCount > 0 && (
                                <div style={{
                                    position: 'absolute', top: -4, right: -4,
                                    width: 16, height: 16, borderRadius: '50%',
                                    background: '#e06c5e', fontSize: 9, fontWeight: 700,
                                    color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center',
                                }}>
                                    {unreadCount > 9 ? '9+' : unreadCount}
                                </div>
                            )}
                        </button>
                        {/* Dropdown */}
                        {notifOpen && (
                            <>
                                <div style={{ position: 'fixed', inset: 0, zIndex: 49 }} onClick={() => setNotifOpen(false)} />
                                <div style={{
                                    position: 'absolute', top: 42, right: 0, zIndex: 50,
                                    width: 340, maxHeight: 420, overflowY: 'auto',
                                    background: 'rgba(8,12,28,0.98)', backdropFilter: 'blur(20px)',
                                    border: '1px solid var(--border-color)', borderRadius: 12,
                                    boxShadow: '0 16px 48px rgba(0,0,0,0.5)',
                                }}>
                                    <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border-color)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                        <span style={{ fontSize: 13, fontWeight: 700 }}>Activity Feed</span>
                                        <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Recent events</span>
                                    </div>
                                    {activities.length === 0 ? (
                                        <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: 13 }}>
                                            No recent activity
                                        </div>
                                    ) : activities.map((a, i) => (
                                        <div key={i} style={{
                                            padding: '10px 16px', borderBottom: i < activities.length - 1 ? '1px solid rgba(255,255,255,0.04)' : 'none',
                                            display: 'flex', alignItems: 'flex-start', gap: 10,
                                        }}>
                                            <div style={{ width: 6, height: 6, borderRadius: '50%', background: a.color || '#d4a24a', flexShrink: 0, marginTop: 5 }} />
                                            <div style={{ flex: 1 }}>
                                                <div style={{ fontSize: 12, lineHeight: 1.4 }}>{a.text}</div>
                                                <div style={{ fontSize: 10, color: 'var(--text-secondary)', marginTop: 2 }}>
                                                    {new Date(a.createdAt).toLocaleTimeString()}
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </>
                        )}
                    </div>
                    </div>
                </div>
                <div style={{ flex: 1, overflow: 'auto', padding: 24 }}>
                    <div className="page-enter">
                        <ErrorBoundary>
                            {children}
                        </ErrorBoundary>
                    </div>
                </div>
            </main>

            <CommandPalette />

            <style>{`
                @media (max-width: 768px) {
                    .sidebar-desktop { display: none !important; }
                    .sidebar-mobile { display: flex !important; }
                    .mobile-menu-btn { display: flex !important; }
                    .mobile-overlay { display: block !important; }
                }
            `}</style>
        </div>
    );
}
