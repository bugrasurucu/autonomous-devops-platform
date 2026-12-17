'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Socket } from 'socket.io-client';

type Handler = (payload: any) => void;

interface LiveContextValue {
    connected: boolean;
    /** Subscribe to a server event for the caller's account; returns the unsubscribe function. */
    on: (event: string, handler: Handler) => () => void;
}

const LiveContext = createContext<LiveContextValue>({ connected: false, on: () => () => undefined });

/**
 * One Socket.IO connection per signed-in tab. The API sends only the caller's own events
 * (DEPLOYMENT_UPDATED, NEW_ACTIVITY, AGENT_STEP, INCIDENT_* ...), authenticated with the JWT.
 */
export function LiveProvider({ token, children }: { token: string | null; children: ReactNode }) {
    const socket = useRef<Socket | null>(null);
    const handlers = useRef(new Map<string, Set<Handler>>());
    const [connected, setConnected] = useState(false);

    useEffect(() => {
        if (!token) return;
        let cancelled = false;
        (async () => {
            const { io } = await import('socket.io-client');
            if (cancelled) return;
            const api = process.env.NEXT_PUBLIC_API_URL || '/api';
            // same origin when the API is proxied under /api, otherwise the API's own origin
            const origin = api.startsWith('http') ? api.replace(/\/api\/?$/, '') : undefined;
            const s = io(origin ?? '', { auth: { token }, reconnectionDelayMax: 10_000 });
            socket.current = s;
            s.on('connect', () => setConnected(true));
            s.on('disconnect', () => setConnected(false));
            s.onAny((event: string, payload: unknown) => handlers.current.get(event)?.forEach((h) => h(payload)));
        })();
        return () => {
            cancelled = true;
            socket.current?.disconnect();
            socket.current = null;
            setConnected(false);
        };
    }, [token]);

    const on = (event: string, handler: Handler) => {
        const set = handlers.current.get(event) ?? new Set<Handler>();
        set.add(handler);
        handlers.current.set(event, set);
        return () => {
            set.delete(handler);
        };
    };

    return <LiveContext.Provider value={{ connected, on }}>{children}</LiveContext.Provider>;
}

export const useLive = () => useContext(LiveContext);

/** Calls `handler` for each of `events` while the component is mounted. */
export function useLiveEvent(events: string | string[], handler: Handler) {
    const { on } = useLive();
    const ref = useRef(handler);
    useEffect(() => {
        ref.current = handler;
    });
    const key = Array.isArray(events) ? events.join('|') : events;
    useEffect(() => {
        const offs = key.split('|').map((e) => on(e, (p) => ref.current(p)));
        return () => offs.forEach((off) => off());
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
}
