/** Minimal Prometheus HTTP API client (instant queries). Base URL comes from server config only. */
export async function queryInstant(
    baseUrl: string,
    promql: string,
    timeoutMs = 5000,
    fetchImpl: typeof fetch = fetch,
): Promise<number | null> {
    const url = new URL('/api/v1/query', baseUrl);
    url.searchParams.set('query', promql);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetchImpl(url, { signal: ctrl.signal });
        if (!res.ok) return null;
        const body: any = await res.json();
        if (body?.status !== 'success') return null;
        const first = body.data?.result?.[0]?.value?.[1];
        const n = Number(first);
        return first === undefined || !Number.isFinite(n) ? null : n;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}
