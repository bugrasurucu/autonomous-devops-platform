'use client';

import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react';

type Theme = 'dark' | 'light' | 'system';

interface ThemeContextType {
    theme: Theme;
    resolvedTheme: 'dark' | 'light';
    setTheme: (t: Theme) => void;
}

const KEY = 'orbitron-theme';
const ThemeContext = createContext<ThemeContextType>({ theme: 'dark', resolvedTheme: 'dark', setTheme: () => undefined });
export const useTheme = () => useContext(ThemeContext);

/* The saved choice and the system preference both live outside React: read them as external stores. */
const listeners = new Set<() => void>();
function subscribe(onChange: () => void) {
    listeners.add(onChange);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', onChange);
    window.addEventListener('storage', onChange);
    return () => {
        listeners.delete(onChange);
        mq.removeEventListener('change', onChange);
        window.removeEventListener('storage', onChange);
    };
}
const savedTheme = (): Theme => {
    const t = localStorage.getItem(KEY);
    return t === 'light' || t === 'system' ? t : 'dark';
};
const systemTheme = (): 'dark' | 'light' => (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

export function ThemeProvider({ children }: { children: ReactNode }) {
    const theme = useSyncExternalStore(subscribe, savedTheme, () => 'dark' as Theme);
    const system = useSyncExternalStore(subscribe, systemTheme, () => 'dark' as const);
    const resolvedTheme = theme === 'system' ? system : theme;

    useEffect(() => {
        document.documentElement.setAttribute('data-theme', resolvedTheme);
    }, [resolvedTheme]);

    const setTheme = (t: Theme) => {
        localStorage.setItem(KEY, t);
        listeners.forEach((l) => l());
    };

    return <ThemeContext.Provider value={{ theme, resolvedTheme, setTheme }}>{children}</ThemeContext.Provider>;
}
