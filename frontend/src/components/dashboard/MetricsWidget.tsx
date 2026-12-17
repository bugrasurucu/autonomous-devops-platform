'use client';

import { useEffect, useState } from 'react';
import { Icon } from '@/components/Icon';
import {
  LineChart, Line, BarChart, Bar,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts';
import { api } from '@/lib/api';

interface UsageResponse {
  usedTokens: number;
  monthlyBudgetTokens: number;
  costUsd: number;
  byAgent: Array<{ agentId: string; _sum: { inputTokens: number | null; outputTokens: number | null } }>;
  timeline: Array<{ bucket: string; tokens: number }>;
}

const AGENT_COLORS: Record<string, string> = {
  'infra-agent': '#d4a24a',
  'pipeline-agent': '#68b88a',
  'finops-agent': '#d9a441',
  'sre-agent': '#e06c5e',
  'bootstrap-agent': '#8fa3b8',
};

const tooltipStyle = { background: '#1a1d21', border: '1px solid rgba(0,255,200,0.2)', borderRadius: 8, fontSize: 12 };

/** Real LLM token usage from GET /api/token-usage — no generated or hard-coded data. */
export default function MetricsWidget() {
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const data = (await api.getTokenUsage()) as UsageResponse;
        if (alive) { setUsage(data); setError(false); }
      } catch {
        if (alive) setError(true);
      }
    };
    load();
    const id = setInterval(load, 15_000);
    return () => { alive = false; clearInterval(id); };
  }, []);

  const timeline = (usage?.timeline ?? []).map((b) => ({
    time: new Date(b.bucket).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    tokens: b.tokens,
  }));
  const byAgent = (usage?.byAgent ?? []).map((a) => {
    const tokens = (a._sum.inputTokens ?? 0) + (a._sum.outputTokens ?? 0);
    return { name: a.agentId.replace('-agent', ''), tokens, fill: AGENT_COLORS[a.agentId] ?? '#a2a9b1' };
  }).sort((a, b) => b.tokens - a.tokens);
  const hasUsage = (usage?.usedTokens ?? 0) > 0;
  const pct = usage && usage.monthlyBudgetTokens > 0 ? Math.min(100, Math.round((usage.usedTokens / usage.monthlyBudgetTokens) * 100)) : 0;

  return (
    <div className="glass-card" style={{ padding: 20, marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 16 }}>
        <h3 style={{ fontSize: 14, fontWeight: 600 }}><Icon name="chart" /> LLM Token Usage</h3>
        <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
          {error
            ? 'Could not load usage'
            : usage
              ? `${usage.usedTokens.toLocaleString()} / ${usage.monthlyBudgetTokens.toLocaleString()} tokens this month (${pct}%) · $${usage.costUsd.toFixed(4)}`
              : 'Loading…'}
        </span>
      </div>

      {!hasUsage && !error && usage && (
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 12 }}>
          No LLM usage recorded yet. Run an agent with a configured model and real token counts will appear here.
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
        <div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>Tokens per hour (last 12h)</div>
          <ResponsiveContainer width="100%" height={160}>
            <LineChart data={timeline}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(162, 169, 177,0.1)" />
              <XAxis dataKey="time" tick={{ fill: '#a2a9b1', fontSize: 10 }} />
              <YAxis tick={{ fill: '#a2a9b1', fontSize: 10 }} allowDecimals={false} />
              <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: '#a2a9b1' }} />
              <Line type="monotone" dataKey="tokens" stroke="#68b88a" strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>

        <div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>Tokens by agent (this month)</div>
          <ResponsiveContainer width="100%" height={160}>
            <BarChart data={byAgent} layout="vertical">
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(162, 169, 177,0.1)" />
              <XAxis type="number" tick={{ fill: '#a2a9b1', fontSize: 10 }} allowDecimals={false} />
              <YAxis type="category" dataKey="name" tick={{ fill: '#ece9e2', fontSize: 11 }} width={70} />
              <Tooltip contentStyle={tooltipStyle} />
              <Bar dataKey="tokens" radius={[0, 4, 4, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
