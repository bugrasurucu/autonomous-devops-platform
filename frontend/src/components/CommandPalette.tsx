'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import type { DeploymentSummary } from '@/lib/types';
import { Icon, type IconName } from './Icon';

interface Command {
    label: string;
    hint?: string;
    href: string;
    icon: IconName;
}

const PAGES: Command[] = [
    { label: 'New deployment', href: '/dashboard/deployments/new', icon: 'rocket' },
    { label: 'Overview', href: '/dashboard', icon: 'chart' },
    { label: 'Deployments', href: '/dashboard/deployments', icon: 'deploy' },
    { label: 'Incidents', href: '/dashboard/incidents', icon: 'siren' },
    { label: 'Agents', href: '/dashboard/agents', icon: 'agent' },
    { label: 'Costs', href: '/dashboard/costs', icon: 'cost' },
    { label: 'Settings', href: '/dashboard/settings', icon: 'settings' },
    { label: 'Audit log', href: '/dashboard/audit', icon: 'doc' },
    { label: 'Plan and billing', href: '/dashboard/billing', icon: 'card' },
];

/** Jump to a page or a deployment: Ctrl+K or ⌘K. */
export default function CommandPalette() {
    const router = useRouter();
    const dialog = useRef<HTMLDialogElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const [query, setQuery] = useState('');
    const [index, setIndex] = useState(0);
    const [deployments, setDeployments] = useState<DeploymentSummary[]>([]);

    const open = () => {
        setQuery('');
        setIndex(0);
        dialog.current?.showModal();
        input.current?.focus();
        api.deployments.list(30).then(setDeployments).catch(() => undefined);
    };

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                if (dialog.current?.open) dialog.current.close();
                else open();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const results = useMemo(() => {
        const q = query.trim().toLowerCase();
        const all: Command[] = [
            ...PAGES,
            ...deployments.map((d) => ({ label: d.projectName, hint: `${d.deployId}  ${d.provider} ${d.environment}`, href: `/dashboard/deployments/${d.deployId}`, icon: 'deploy' as IconName })),
        ];
        return (q ? all.filter((c) => `${c.label} ${c.hint ?? ''}`.toLowerCase().includes(q)) : all).slice(0, 12);
    }, [query, deployments]);

    const go = (c: Command | undefined) => {
        if (!c) return;
        dialog.current?.close();
        router.push(c.href);
    };

    return (
        <>
            <button className="btn-ghost btn-sm" onClick={open} style={{ minWidth: 220, justifyContent: 'space-between', color: 'var(--text-muted)' }}>
                <span className="row">
                    <Icon name="search" size={14} /> Search or jump to
                </span>
                <kbd className="mono small">Ctrl K</kbd>
            </button>
            <dialog ref={dialog} className="modal" aria-label="Search" style={{ marginTop: '12vh' }}>
                <div style={{ padding: 12, borderBottom: '1px solid var(--border-color)' }}>
                    <input
                        ref={input}
                        className="input-field"
                        placeholder="Page, project or deployment id"
                        value={query}
                        onChange={(e) => {
                            setQuery(e.target.value);
                            setIndex(0);
                        }}
                        onKeyDown={(e) => {
                            if (e.key === 'ArrowDown') {
                                e.preventDefault();
                                setIndex((i) => Math.min(i + 1, results.length - 1));
                            } else if (e.key === 'ArrowUp') {
                                e.preventDefault();
                                setIndex((i) => Math.max(i - 1, 0));
                            } else if (e.key === 'Enter') go(results[index]);
                        }}
                        aria-controls="palette-results"
                    />
                </div>
                <ul id="palette-results" role="listbox" style={{ listStyle: 'none', padding: 6, maxHeight: 360, overflowY: 'auto' }}>
                    {results.map((c, i) => (
                        <li key={c.href} role="option" aria-selected={i === index}>
                            <button
                                onClick={() => go(c)}
                                onMouseEnter={() => setIndex(i)}
                                className="row"
                                style={{
                                    width: '100%', padding: '8px 10px', border: 0, borderRadius: 5, cursor: 'pointer', textAlign: 'left',
                                    background: i === index ? 'var(--bg-tertiary)' : 'none', color: 'var(--text-primary)', font: 'inherit', fontSize: 14,
                                }}
                            >
                                <Icon name={c.icon} size={15} />
                                <span>{c.label}</span>
                                {c.hint && <span className="mono muted small" style={{ marginLeft: 'auto' }}>{c.hint}</span>}
                            </button>
                        </li>
                    ))}
                    {results.length === 0 && <li className="muted small" style={{ padding: 12 }}>Nothing matches.</li>}
                </ul>
            </dialog>
        </>
    );
}
