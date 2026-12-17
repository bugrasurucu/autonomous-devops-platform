'use client';

import { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { api } from './api';

interface User {
    id: string;
    email: string;
    name: string;
    plan: string;
    planLimits: any;
    avatar?: string;
    company?: string;
}

interface AuthContextType {
    user: User | null;
    token: string | null;
    loading: boolean;
    login: (email: string, password: string, totpCode?: string) => Promise<void>;
    loginWithToken: (token: string) => Promise<void>;
    register: (email: string, password: string, name: string) => Promise<void>;
    logout: () => void;
    updateUser: (data: Partial<User>) => void;
}

const AuthContext = createContext<AuthContextType>({
    user: null,
    token: null,
    loading: true,
    login: async () => { },
    loginWithToken: async () => { },
    register: async () => { },
    logout: () => { },
    updateUser: () => { },
});

export function AuthProvider({ children }: { children: ReactNode }) {
    const [user, setUser] = useState<User | null>(null);
    const [token, setToken] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        // the token lives in browser storage, which only exists after hydration
        const savedToken = localStorage.getItem('token');
        if (!savedToken) {
            // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of browser storage on mount
            setLoading(false);
            return;
        }
        setToken(savedToken);
        // Validate token against backend
        api.getMe()
            .then((userData) => {
                setUser(userData);
                localStorage.setItem('user', JSON.stringify(userData));
            })
            .catch(() => {
                // Token expired or invalid — clear state
                localStorage.removeItem('token');
                localStorage.removeItem('user');
                setToken(null);
                setUser(null);
            })
            .finally(() => setLoading(false));
    }, []);

    const login = async (email: string, password: string, totpCode?: string) => {
        const data = await api.login({ email, password, totpCode });
        localStorage.setItem('token', data.token);
        localStorage.setItem('user', JSON.stringify(data.user));
        setToken(data.token);
        setUser(data.user);
    };

    const loginWithToken = async (tokenString: string) => {
        localStorage.setItem('token', tokenString);
        setToken(tokenString);
        // Validate token and get user
        const userData = await api.getMe();
        setUser(userData);
        localStorage.setItem('user', JSON.stringify(userData));
    };

    const register = async (email: string, password: string, name: string) => {
        const data = await api.register({ email, password, name });
        localStorage.setItem('token', data.token);
        localStorage.setItem('user', JSON.stringify(data.user));
        setToken(data.token);
        setUser(data.user);
    };

    const logout = () => {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        setToken(null);
        setUser(null);
    };

    const updateUser = (data: Partial<User>) => {
        if (user) {
            const updated = { ...user, ...data };
            setUser(updated);
            localStorage.setItem('user', JSON.stringify(updated));
        }
    };

    return (
        <AuthContext.Provider value={{ user, token, loading, login, loginWithToken, register, logout, updateUser }}>
            {children}
        </AuthContext.Provider>
    );
}

export const useAuth = () => useContext(AuthContext);
