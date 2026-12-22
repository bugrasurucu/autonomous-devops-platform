/**
 * Live Google Cloud prices from the Cloud Billing Catalog API:
 *   https://cloudbilling.googleapis.com/v1/services/<service>/skus?currencyCode=USD
 * The catalog is public, but Google answers only requests that carry an API key (from any project with the Cloud
 * Billing API enabled; no IAM role and no billing account are involved). Opt in with LIVE_PRICING=gcp and
 * GCP_PRICING_API_KEY. The key goes in a header, never in a URL or a log line.
 *
 * Each rate is used only when exactly one on-demand price matches it, in the unit expected, within a factor of four
 * of the list price below. Anything else (a renamed SKU, a new edition, an odd unit) keeps that line an estimate and
 * is logged, so a price is never labelled live because of a loose match.
 */
import { Logger } from '@nestjs/common';
import { liveEnabled } from './live-pricing';

/** List prices used when no live rate is available (USD, us-central1, Cloud SQL Enterprise edition). */
export const GCP_LIST_PRICES = {
    /** Cloud Run instance-based billing, on demand */
    runVcpuSecond: 0.000018,
    runGibSecond: 0.000002,
    sqlVcpuHour: 0.0413,
    sqlGbHour: 0.007,
    sqlMicroHour: 0.0105,
    sqlSsdGbMonth: 0.17,
};

export interface GcpMoney {
    currencyCode?: string;
    units?: string | number;
    nanos?: number;
}
export interface GcpSku {
    description: string;
    category?: { resourceFamily?: string; resourceGroup?: string; usageType?: string };
    serviceRegions?: string[];
    pricingInfo?: Array<{
        pricingExpression?: { usageUnit?: string; tieredRates?: Array<{ startUsageAmount?: number; unitPrice?: GcpMoney }> };
    }>;
}
export interface GcpRates {
    region: string;
    fetchedAt: string;
    /** null: the Cloud Run lines stay estimates */
    run: { vcpuSecond: number; gibSecond: number } | null;
    /** null: the Cloud SQL lines stay estimates */
    sql: { vcpuHour: number; gbHour: number; microHour: number; ssdGbMonth: number } | null;
    /** each rate that was not used, and why */
    missing: string[];
}

const SECONDS_PER: Record<string, number> = { s: 1, min: 60, h: 3600, d: 86_400, mo: 730 * 3600 };
/** price per GB to price per GiB */
const GB_TO_GIB = 1.073741824;

/** The first paid tier: a free allowance shows as a tier priced at zero, which the cost model does not count. */
function tierPrice(sku: GcpSku): number | null {
    const tiers = sku.pricingInfo?.[0]?.pricingExpression?.tieredRates ?? [];
    for (const t of tiers) {
        const m = t.unitPrice;
        if (!m || (m.currencyCode && m.currencyCode !== 'USD')) continue;
        const price = Number(m.units ?? 0) + (m.nanos ?? 0) / 1e9;
        if (Number.isFinite(price) && price > 0) return price;
    }
    return null;
}

/** The SKU's price per `per` (and per GiB when `perGib`), or why it cannot be read that way. */
function priceIn(sku: GcpSku, perGib: boolean, per: 's' | 'h' | 'mo'): number | string {
    const unit = sku.pricingInfo?.[0]?.pricingExpression?.usageUnit ?? '';
    const m = /^(?:(GiBy|GBy)\.)?(s|min|h|d|mo)$/.exec(unit);
    if (!m || Boolean(m[1]) !== perGib) return `unexpected unit "${unit}"`;
    const price = tierPrice(sku);
    if (price === null) return 'no USD price';
    const perSize = m[1] === 'GBy' ? price * GB_TO_GIB : price;
    return (perSize / SECONDS_PER[m[2]]) * SECONDS_PER[per];
}

const onDemandIn = (region: string) => (s: GcpSku) =>
    (s.category?.usageType ?? 'OnDemand') === 'OnDemand' &&
    (s.serviceRegions ?? [region]).includes(region) &&
    !/Commit|Extended|Enterprise Plus/i.test(s.description);

/**
 * One rate from the SKUs that match: exactly one distinct price, in range of the list price. Records why otherwise.
 */
function pickRate(
    skus: GcpSku[],
    name: string,
    match: (s: GcpSku) => boolean,
    perGib: boolean,
    per: 's' | 'h' | 'mo',
    list: number,
    missing: string[],
): number | null {
    const prices = new Set<number>();
    const problems: string[] = [];
    for (const s of skus.filter(match)) {
        const p = priceIn(s, perGib, per);
        if (typeof p === 'string') problems.push(`${s.description}: ${p}`);
        else prices.add(+p.toPrecision(10));
    }
    if (prices.size === 0) {
        missing.push(`${name}: ${problems[0] ?? 'no matching SKU'}`);
        return null;
    }
    if (prices.size > 1) {
        missing.push(`${name}: ${prices.size} different prices match, so none is used`);
        return null;
    }
    const [price] = [...prices];
    if (price < list / 4 || price > list * 4) {
        missing.push(`${name}: ${price} is too far from the list price ${list}`);
        return null;
    }
    return price;
}

/** Pure: the rates the cost model needs, from the Cloud Run and Cloud SQL SKU lists of the catalog. */
export function parseGcpRates(region: string, runSkus: GcpSku[], sqlSkus: GcpSku[]): GcpRates {
    const missing: string[] = [];
    const L = GCP_LIST_PRICES;
    const here = onDemandIn(region);

    const vcpuSecond = pickRate(
        runSkus,
        'Cloud Run CPU',
        (s) => here(s) && s.description === `Services CPU (Instance-based billing) in ${region}`,
        false,
        's',
        L.runVcpuSecond,
        missing,
    );
    const gibSecond = pickRate(
        runSkus,
        'Cloud Run memory',
        (s) => here(s) && s.description === `Services Memory (Instance-based billing) in ${region}`,
        true,
        's',
        L.runGibSecond,
        missing,
    );

    // Enterprise edition, one zone; high availability is priced as twice the zonal rate, as the static model does
    const pg = (s: GcpSku) => here(s) && /PostgreSQL: Zonal/.test(s.description);
    const vcpuHour = pickRate(sqlSkus, 'Cloud SQL vCPU', (s) => pg(s) && /PostgreSQL: Zonal - vCPU/.test(s.description), false, 'h', L.sqlVcpuHour, missing);
    const gbHour = pickRate(sqlSkus, 'Cloud SQL memory', (s) => pg(s) && /PostgreSQL: Zonal - RAM/.test(s.description), true, 'h', L.sqlGbHour, missing);
    const microHour = pickRate(
        sqlSkus,
        'Cloud SQL db-f1-micro',
        (s) => pg(s) && s.category?.resourceGroup === 'SQLGen2InstancesF1Micro',
        false,
        'h',
        L.sqlMicroHour,
        missing,
    );
    const ssdGbMonth = pickRate(
        sqlSkus,
        'Cloud SQL SSD storage',
        (s) => pg(s) && s.category?.resourceGroup === 'SSD' && /PostgreSQL: Zonal - Standard storage/.test(s.description),
        true,
        'mo',
        L.sqlSsdGbMonth,
        missing,
    );

    return {
        region,
        fetchedAt: new Date().toISOString(),
        run: vcpuSecond !== null && gibSecond !== null ? { vcpuSecond, gibSecond } : null,
        sql: vcpuHour !== null && gbHour !== null && microHour !== null && ssdGbMonth !== null ? { vcpuHour, gbHour, microHour, ssdGbMonth } : null,
        missing,
    };
}

// ---- fetching (opt-in) -------------------------------------------------------------------------------------------
const logger = new Logger('GcpPricing');
const API = 'https://cloudbilling.googleapis.com/v1';
const TTL_MS = 24 * 3600 * 1000;
let cached: GcpRates | null = null;
let inflight: Promise<GcpRates | null> | null = null;

const apiKey = () => process.env.GCP_PRICING_API_KEY?.trim() || '';

export function getLiveGcpRates(): GcpRates | null {
    if (!liveEnabled('gcp') || !apiKey()) return null;
    if (!cached || Date.now() - Date.parse(cached.fetchedAt) > 3 * TTL_MS) return null;
    return cached;
}
export function setLiveGcpRatesForTest(r: GcpRates | null) {
    cached = r;
}
/** For the costs page: whether live prices were asked for and whether the key that needs is there. */
export function gcpPricingStatus() {
    const live = getLiveGcpRates();
    return { enabled: liveEnabled('gcp'), keySet: Boolean(apiKey()), live: Boolean(live), region: live?.region ?? null, fetchedAt: live?.fetchedAt ?? null };
}

type Fetch = (
    url: string,
    init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** Every page of one catalog list; the key is sent as a header. */
async function list<T>(path: string, field: string, key: string, fetchFn: Fetch): Promise<T[]> {
    const out: T[] = [];
    let token = '';
    for (let page = 0; page < 20; page++) {
        const q = new URLSearchParams({ pageSize: '5000', ...(field === 'skus' ? { currencyCode: 'USD' } : {}), ...(token ? { pageToken: token } : {}) });
        const res = await fetchFn(`${API}/${path}?${q}`, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(60_000) });
        if (!res.ok) throw new Error(`Cloud Billing Catalog ${path.split('/')[0]} -> HTTP ${res.status}`);
        const body = (await res.json()) as Record<string, unknown>;
        out.push(...((body[field] as T[] | undefined) ?? []));
        token = typeof body.nextPageToken === 'string' ? body.nextPageToken : '';
        if (!token) break;
    }
    return out;
}

/** Fetches the Cloud Run and Cloud SQL SKUs and parses them. Service IDs are looked up by name, not hard-coded. */
export async function fetchGcpRates(region: string, key: string, fetchFn: Fetch = fetch): Promise<GcpRates> {
    const services = await list<{ serviceId: string; displayName: string }>('services', 'services', key, fetchFn);
    const id = (name: string) => {
        const s = services.find((x) => x.displayName === name);
        if (!s || !/^[A-Z0-9-]{6,20}$/.test(s.serviceId)) throw new Error(`the catalog has no service named ${name}`);
        return s.serviceId;
    };
    const [run, sql] = await Promise.all([
        list<GcpSku>(`services/${id('Cloud Run')}/skus`, 'skus', key, fetchFn),
        list<GcpSku>(`services/${id('Cloud SQL')}/skus`, 'skus', key, fetchFn),
    ]);
    return parseGcpRates(region, run, sql);
}

export async function refreshGcpRates(region = process.env.GCP_PRICING_REGION || 'us-central1'): Promise<GcpRates | null> {
    const key = apiKey();
    if (!key) return null;
    if (!/^[a-z]+-[a-z]+[0-9]{1,2}$/.test(region)) {
        logger.warn(`invalid GCP_PRICING_REGION "${region}"`);
        return null;
    }
    if (cached && cached.region === region && Date.now() - Date.parse(cached.fetchedAt) < TTL_MS) return cached;
    if (inflight !== null) return inflight;
    inflight = (async () => {
        try {
            const rates = await fetchGcpRates(region, key);
            for (const m of rates.missing) logger.warn(`Google Cloud price not used, the estimate stays: ${m}`);
            if (!rates.run && !rates.sql) return cached;
            cached = rates;
            logger.log(`live Google Cloud prices loaded for ${region}${rates.missing.length ? ` (${rates.missing.length} kept as estimates)` : ''}`);
            return rates;
        } catch (e) {
            logger.warn(`live Google Cloud pricing unavailable (${(e as Error).message}); keeping estimates`);
            return cached;
        } finally {
            inflight = null;
        }
    })();
    return inflight;
}

export function startGcpPricing(): void {
    if (!liveEnabled('gcp')) return;
    if (!apiKey()) {
        logger.warn('LIVE_PRICING lists gcp, but GCP_PRICING_API_KEY is not set: Google Cloud prices stay estimates');
        return;
    }
    void refreshGcpRates();
    // hourly, but prices younger than a day are kept: only a failed fetch is tried again sooner
    setInterval(() => void refreshGcpRates(), 3600 * 1000).unref();
}
