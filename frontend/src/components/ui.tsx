'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Check, DeployStatus, Incident, ReleaseState, StageStatus } from '@/lib/types';
import { Icon } from './Icon';

/* Stamps carry the truth state of a result. Colour only means something: passed, failed, waiting on a person, not run. */

const STAGE: Record<StageStatus, [string, string]> = {
    passed: ['passed', 'real'],
    warning: ['warning', 'held'],
    failed: ['failed', 'failed'],
    skipped: ['skipped', 'notrun'],
    pending: ['pending', 'notrun'],
    running: ['running', 'live'],
    waiting: ['waiting', 'held'],
};
/** `ended`: the run is over, so a stage it never reached did not run rather than wait its turn. */
export function StageStamp({ status, ended = false }: { status: StageStatus; ended?: boolean }) {
    if (ended && status === 'pending') return <span className="stamp notrun">not run</span>;
    const [label, cls] = STAGE[status] ?? [status, 'notrun'];
    return <span className={`stamp ${cls}`}>{label}</span>;
}

export function CheckStamp({ check }: { check: Check }) {
    if (!check.executed) return <span className="stamp notrun">not run</span>;
    if (check.ok === false) return <span className={`stamp ${check.blocking ? 'failed' : 'held'}`}>{check.blocking ? 'failed' : 'findings'}</span>;
    // the tool ran but gave no result, for example because it timed out: that is not a pass
    if (check.ok === null) return <span className="stamp notrun">no verdict</span>;
    return <span className="stamp real">passed</span>;
}

const DEPLOY: Record<DeployStatus, [string, string]> = {
    pending: ['queued', 'notrun'],
    running: ['running', 'live'],
    awaiting_approval: ['approval', 'held'],
    success: ['done', 'real'],
    failed: ['failed', 'failed'],
    cancelled: ['rejected', 'notrun'],
};
export function DeployStamp({ status }: { status: DeployStatus }) {
    const [label, cls] = DEPLOY[status] ?? [status, 'notrun'];
    return <span className={`stamp ${cls}`}>{label}</span>;
}

const RELEASE: Record<ReleaseState['status'], [string, string]> = {
    building: ['building', 'live'],
    starting: ['starting', 'live'],
    healthy: ['answering', 'real'],
    unhealthy: ['down', 'failed'],
    stopped: ['stopped', 'notrun'],
    'build-failed': ['no build', 'failed'],
};
export function ReleaseStamp({ status }: { status: ReleaseState['status'] | undefined | null }) {
    if (!status) return <span className="stamp notrun">not released</span>;
    const [label, cls] = RELEASE[status] ?? [status, 'notrun'];
    return <span className={`stamp ${cls}`}>{label}</span>;
}

export function IncidentStamp({ incident }: { incident: Pick<Incident, 'status'> }) {
    if (incident.status === 'resolved') return <span className="stamp real">resolved</span>;
    if (incident.status === 'investigating') return <span className="stamp live">recovering</span>;
    return <span className="stamp failed">open</span>;
}

export function PageHead({ title, lead, actions, back }: { title: ReactNode; lead?: ReactNode; actions?: ReactNode; back?: { href: string; label: string } }) {
    return (
        <header className="page-head">
            <div style={{ minWidth: 0 }}>
                {back && (
                    <Link href={back.href} className="crumb">
                        <Icon name="up" style={{ transform: 'rotate(-90deg)' }} /> {back.label}
                    </Link>
                )}
                <h1>{title}</h1>
                {lead && <p>{lead}</p>}
            </div>
            {actions && <div className="row">{actions}</div>}
        </header>
    );
}

export function Panel({ title, actions, children, flush }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean }) {
    return (
        <section className="panel">
            {(title || actions) && (
                <div className="panel-head">
                    {typeof title === 'string' ? <h2>{title}</h2> : title}
                    {actions && <div className="row">{actions}</div>}
                </div>
            )}
            {flush ? children : <div className="panel-body">{children}</div>}
        </section>
    );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
    return (
        <div className="empty">
            <h3>{title}</h3>
            {children && <p>{children}</p>}
            {action}
        </div>
    );
}

export function Loading({ label = 'Loading' }: { label?: string }) {
    return (
        <div className="row secondary small" style={{ padding: 24, justifyContent: 'center' }} role="status">
            <span className="orbit-loader" style={{ width: 18, height: 18 }} /> {label}
        </div>
    );
}

export function ErrorNote({ error, retry }: { error: string; retry?: () => void }) {
    return (
        <div className="notice bad" role="alert">
            <Icon name="warning" />
            <div style={{ flex: 1 }}>{error}</div>
            {retry && (
                <button className="btn-ghost btn-sm" onClick={retry}>
                    Try again
                </button>
            )}
        </div>
    );
}

/** A confirmation dialog for actions that change or remove something. */
export function Confirm({
    open,
    title,
    children,
    confirmLabel,
    danger,
    busy,
    onConfirm,
    onClose,
}: {
    open: boolean;
    title: string;
    children: ReactNode;
    confirmLabel: string;
    danger?: boolean;
    busy?: boolean;
    onConfirm: () => void;
    onClose: () => void;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const d = ref.current;
        if (!d) return;
        if (open && !d.open) d.showModal();
        if (!open && d.open) d.close();
    }, [open]);
    return (
        <dialog ref={ref} className="modal" onClose={onClose} aria-labelledby="confirm-title">
            <div className="modal-body">
                <h2 id="confirm-title">{title}</h2>
                <div className="secondary small">{children}</div>
            </div>
            <div className="modal-actions">
                <button className="btn-ghost btn-sm" onClick={onClose} disabled={busy}>
                    Cancel
                </button>
                <button className={`${danger ? 'btn-danger' : 'btn-primary'} btn-sm`} onClick={onConfirm} disabled={busy}>
                    {busy ? 'Working' : confirmLabel}
                </button>
            </div>
        </dialog>
    );
}

/**
 * Loads data, and again whenever `deps` change. `loading` is true until the load for the current
 * `deps` settles; `reload` fetches again in the background, keeping what is shown until it returns.
 */
export function useData<T>(load: () => Promise<T>, deps: unknown[] = []) {
    const key = JSON.stringify(deps);
    const [state, setState] = useState<{ key: string | null; data: T | null; error: string | null }>({ key: null, data: null, error: null });
    const seq = useRef(0);
    const loader = useRef(load);
    useEffect(() => {
        loader.current = load;
    });

    const run = useCallback(async (forKey: string) => {
        const n = ++seq.current;
        try {
            const data = await loader.current();
            if (n === seq.current) setState({ key: forKey, data, error: null });
        } catch (e: any) {
            if (n === seq.current) setState((s) => ({ key: forKey, data: s.data, error: e?.message ?? 'Could not load' }));
        }
    }, []);

    useEffect(() => {
        void run(key);
    }, [key, run]);

    return {
        data: state.data,
        error: state.error,
        loading: state.key !== key,
        reload: () => run(key),
        setData: (data: T | null) => setState((s) => ({ ...s, data })),
    };
}
