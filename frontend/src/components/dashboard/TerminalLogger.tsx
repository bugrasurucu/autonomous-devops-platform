'use client';

import { useEffect, useState, useRef, useCallback } from 'react';
import { useAuth } from '@/lib/auth-context';
import { stripEmoji } from '@/components/Icon';

interface LogEntry {
    id: string;
    timestamp: string;
    level: 'info' | 'warn' | 'error' | 'success' | 'debug';
    source: string;
    message: string;
}

const LEVEL_COLOR: Record<string, string> = {
    info: 'var(--text-secondary)', warn: 'var(--warning)', error: 'var(--danger)', success: 'var(--success)', debug: 'var(--text-muted)',
};
const LEVEL_LABEL: Record<string, string> = { info: 'INFO', warn: 'WARN', error: 'ERR', success: 'OK', debug: 'DBG' };

/**
 * Live system log. Shows only what the API streams; when the stream is down it says so
 * instead of inventing entries.
 */
export default function TerminalLogger() {
    const { token } = useAuth();
    const [logs, setLogs] = useState<LogEntry[]>([]);
    const [connected, setConnected] = useState(false);
    const [paused, setPaused] = useState(false);
    const [filter, setFilter] = useState<string>('all');
    const containerRef = useRef<HTMLDivElement>(null);
    const pausedRef = useRef(false);
    pausedRef.current = paused;

    const addLog = useCallback((entry: LogEntry) => {
        if (pausedRef.current) return;
        setLogs((prev) => [...prev, entry].slice(-100));
    }, []);

    useEffect(() => {
        if (!paused && containerRef.current) containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }, [logs, paused]);

    useEffect(() => {
        const BACKEND = process.env.NEXT_PUBLIC_API_URL || '/api';
        let es: EventSource | null = null;
        let retry: ReturnType<typeof setTimeout> | null = null;
        let stopped = false;

        const connect = () => {
            const url = `${BACKEND}/logs/stream`;
            es = new EventSource(token ? `${url}?token=${token}` : url, { withCredentials: true });
            es.onopen = () => setConnected(true);
            es.addEventListener('log', (e: MessageEvent) => {
                try { addLog(JSON.parse(e.data) as LogEntry); } catch { /* ignore malformed */ }
            });
            es.onerror = () => {
                setConnected(false);
                es?.close();
                if (!stopped) retry = setTimeout(connect, 10_000);
            };
        };
        connect();
        return () => { stopped = true; if (retry) clearTimeout(retry); es?.close(); };
    }, [token, addLog]);

    const filtered = filter === 'all' ? logs : logs.filter((l) => l.level === filter);
    const fmt = (iso: string) => iso.split('T')[1]?.substring(0, 8) ?? iso;

    const pill = (active: boolean): React.CSSProperties => ({
        padding: '2px 8px', borderRadius: 4, fontSize: 11, fontFamily: 'var(--font-mono)', cursor: 'pointer',
        background: active ? 'var(--bg-tertiary)' : 'transparent', color: active ? 'var(--text-primary)' : 'var(--text-muted)',
        border: `1px solid ${active ? 'var(--border-glow)' : 'transparent'}`,
    });

    return (
        <section className="glass-card" style={{ padding: 0, marginBottom: 16, overflow: 'hidden' }} aria-label="System log">
            <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border-color)', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <span className={`status-dot ${connected ? 'active' : 'idle'}`} aria-hidden="true" />
                <span style={{ fontSize: 13, fontWeight: 600 }}>System log</span>
                <span className={`stamp ${connected ? 'real' : 'notrun'}`}>{connected ? 'LIVE' : 'NOT CONNECTED'}</span>
                <div style={{ display: 'flex', gap: 2 }} role="group" aria-label="Filter by level">
                    {['all', 'error', 'warn', 'success'].map((f) => (
                        <button key={f} onClick={() => setFilter(f)} style={pill(filter === f)} aria-pressed={filter === f}>{f}</button>
                    ))}
                </div>
                <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{filtered.length} entries</span>
                    <button className="btn-ghost" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => setPaused((p) => !p)}>{paused ? 'Resume' : 'Pause'}</button>
                    <button className="btn-ghost" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => setLogs([])}>Clear</button>
                </div>
            </div>

            <div ref={containerRef} style={{ height: 200, overflowY: 'auto', padding: '10px 14px', fontFamily: 'var(--font-mono)', fontSize: 12, lineHeight: 1.75, background: '#0d0f11' }}>
                {filtered.length === 0 && (
                    <div style={{ color: 'var(--text-muted)', paddingTop: 54, textAlign: 'center', fontSize: 13, fontFamily: 'var(--font-sans)' }}>
                        {connected ? 'Connected. Nothing has been logged yet.' : 'The log stream is not connected. Retrying every 10 seconds.'}
                    </div>
                )}
                {filtered.map((log) => (
                    <div key={log.id} style={{ display: 'flex', gap: 12, alignItems: 'baseline' }}>
                        <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>{fmt(log.timestamp)}</span>
                        <span style={{ color: LEVEL_COLOR[log.level] ?? 'var(--text-secondary)', flexShrink: 0, width: 36, fontWeight: 600 }}>{LEVEL_LABEL[log.level] ?? log.level}</span>
                        <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>{log.source}</span>
                        <span style={{ color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{stripEmoji(log.message)}</span>
                    </div>
                ))}
            </div>
        </section>
    );
}
