'use client';

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { Icon } from '@/components/Icon';

type ToastType = 'success' | 'error' | 'info' | 'warning';

interface ToastItem {
    id: string;
    type: ToastType;
    title: string;
    message?: string;
}

interface ToastContextType {
    /** Single-line form: `toast('Saved', 'success')`. */
    toast: (message: string, type?: ToastType) => void;
    success: (title: string, message?: string) => void;
    error: (title: string, message?: string) => void;
    info: (title: string, message?: string) => void;
    warning: (title: string, message?: string) => void;
}

const ToastContext = createContext<ToastContextType>({
    toast: () => {},
    success: () => {},
    error: () => {},
    info: () => {},
    warning: () => {},
});

const LOOK: Record<ToastType, { icon: 'ok' | 'fail' | 'info' | 'warning'; color: string }> = {
    success: { icon: 'ok', color: 'var(--success)' },
    error: { icon: 'fail', color: 'var(--danger)' },
    info: { icon: 'info', color: 'var(--accent)' },
    warning: { icon: 'warning', color: 'var(--warning)' },
};

/** Errors stay long enough to read the reason; confirmations get out of the way. */
const LIFETIME: Record<ToastType, number> = { success: 4500, info: 4500, warning: 7000, error: 9000 };

export function ToastProvider({ children }: { children: ReactNode }) {
    const [toasts, setToasts] = useState<ToastItem[]>([]);
    const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

    const dismiss = useCallback((id: string) => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
        clearTimeout(timers.current[id]);
        delete timers.current[id];
    }, []);

    const add = useCallback(
        (type: ToastType, title: string, message?: string) => {
            const id = `t-${Date.now()}-${Math.random().toString(36).slice(2)}`;
            setToasts((prev) => [...prev.slice(-4), { id, type, title, message }]);
            timers.current[id] = setTimeout(() => dismiss(id), LIFETIME[type]);
        },
        [dismiss],
    );

    const toast = useCallback((message: string, type: ToastType = 'info') => add(type, message), [add]);
    const success = useCallback((t: string, m?: string) => add('success', t, m), [add]);
    const error = useCallback((t: string, m?: string) => add('error', t, m), [add]);
    const info = useCallback((t: string, m?: string) => add('info', t, m), [add]);
    const warning = useCallback((t: string, m?: string) => add('warning', t, m), [add]);

    return (
        <ToastContext.Provider value={{ toast, success, error, info, warning }}>
            {children}
            {/* always in the DOM, so screen readers announce what is added to it */}
            <div className="toasts" aria-live="polite" aria-relevant="additions">
                {toasts.map((t) => {
                    const look = LOOK[t.type];
                    return (
                        <div key={t.id} className="toast" role={t.type === 'error' ? 'alert' : 'status'} style={{ borderLeftColor: look.color }}>
                            <span style={{ color: look.color, flexShrink: 0, marginTop: 2 }} aria-hidden="true">
                                <Icon name={look.icon} size={15} />
                            </span>
                            <div style={{ flex: 1, minWidth: 0 }}>
                                <div className="toast-title">{t.title}</div>
                                {t.message && <div className="toast-message">{t.message}</div>}
                            </div>
                            <button type="button" className="toast-close" onClick={() => dismiss(t.id)} aria-label="Dismiss">
                                <Icon name="close" size={14} />
                            </button>
                        </div>
                    );
                })}
            </div>
        </ToastContext.Provider>
    );
}

export function useToast() {
    return useContext(ToastContext);
}
