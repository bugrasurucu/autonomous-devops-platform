/**
 * Live Azure prices from the PUBLIC Azure Retail Prices API (no account, no key, free):
 *   https://prices.azure.com/api/retail/prices?$filter=...
 * Pure parsing + opt-in (LIVE_PRICING=azure) cached refresh; any failure keeps the static estimates.
 */
import { Logger } from '@nestjs/common';
import { kubernetesNode } from './kubernetes-node';
import { liveEnabled } from './live-pricing';

export interface AzureItem {
    skuName: string;
    meterName: string;
    productName: string;
    retailPrice: number;
    unitOfMeasure: string;
    type?: string;
}
export interface AzureRates {
    region: string;
    fetchedAt: string;
    containerVcpuIdleSec: number;
    containerGibIdleSec: number;
    pgB1msHour: number;
    pgStorageGbMonth: number;
    acrBasicDay: number;
    /** Linux pay-as-you-go price per hour of the VM size the Kubernetes target is charged against */
    nodeHour?: Record<string, number>;
}

const pick = (items: AzureItem[], f: (i: AzureItem) => boolean): number | null => {
    const hit = items.find((i) => f(i) && i.retailPrice > 0 && (i.type ?? 'Consumption') === 'Consumption');
    return hit ? hit.retailPrice : null;
};

/** Pure: the few rates the cost model needs from the three API result sets. */
export function parseAzureRates(region: string, containerApps: AzureItem[], postgres: AzureItem[], acr: AzureItem[]): AzureRates | null {
    const containerVcpuIdleSec = pick(
        containerApps,
        (i) => i.skuName === 'Standard' && i.meterName === 'Standard vCPU Idle Usage' && i.unitOfMeasure === '1 Second',
    );
    const containerGibIdleSec = pick(
        containerApps,
        (i) => i.skuName === 'Standard' && i.meterName === 'Standard Memory Idle Usage' && i.unitOfMeasure === '1 GiB Second',
    );
    const pgB1msHour = pick(
        postgres,
        (i) => i.skuName.toLowerCase() === 'b1ms' && /Flexible Server Burstable BS Series Compute$/.test(i.productName) && i.unitOfMeasure === '1 Hour',
    );
    const pgStorageGbMonth = pick(
        postgres,
        (i) => i.skuName === 'Storage' && i.productName === 'Azure Database for PostgreSQL Flex Server Storage' && i.unitOfMeasure === '1 GB/Month',
    );
    const acrBasicDay = pick(acr, (i) => i.skuName === 'Basic' && i.meterName === 'Basic Registry Unit' && i.unitOfMeasure === '1/Day');
    if ([containerVcpuIdleSec, containerGibIdleSec, pgB1msHour, pgStorageGbMonth, acrBasicDay].some((v) => v === null)) return null;
    return {
        region,
        fetchedAt: new Date().toISOString(),
        containerVcpuIdleSec: containerVcpuIdleSec,
        containerGibIdleSec: containerGibIdleSec,
        pgB1msHour: pgB1msHour,
        pgStorageGbMonth: pgStorageGbMonth,
        acrBasicDay: acrBasicDay,
    };
}

/** Pure: the Linux pay-as-you-go hour of a VM size. The same size is also listed for Windows, Spot and Low Priority. */
export function parseNodeHour(items: AzureItem[], sku: string): number | null {
    return pick(items, (i) => i.skuName === sku && !/Windows/i.test(i.productName) && !/Spot|Low Priority/i.test(i.meterName) && i.unitOfMeasure === '1 Hour');
}

const HOURS = 730;
const SECONDS = HOURS * 3600;

/** Pure: Azure lines in the shape the cost model describes (replicas always warm, billed at the idle rate). */
export function priceAzureLines(r: AzureRates, env: string, hasDb: boolean) {
    const prod = env === 'production';
    const replicas = prod ? 2 : 1,
        vcpu = prod ? 0.5 : 0.25,
        gib = prod ? 1 : 0.5;
    const lines = [
        {
            service: 'Azure Container Apps',
            sku: `${replicas} replica${replicas > 1 ? 's' : ''} (${vcpu} vCPU, ${gib}Gi), always warm`,
            monthlyUsd: +(replicas * SECONDS * (vcpu * r.containerVcpuIdleSec + gib * r.containerGibIdleSec)).toFixed(2),
            notes: `LIVE ${r.region} Consumption idle rates ($${r.containerVcpuIdleSec}/vCPU-s, $${r.containerGibIdleSec}/GiB-s); active-request time and the monthly free grant are not modelled`,
        },
    ];
    if (hasDb) {
        lines.push({
            service: 'Azure Database for PostgreSQL Flexible Server',
            sku: 'Burstable B1ms, 32GB storage',
            monthlyUsd: +(HOURS * r.pgB1msHour + 32 * r.pgStorageGbMonth).toFixed(2),
            notes: `LIVE ${r.region} on-demand: $${r.pgB1msHour}/h + $${r.pgStorageGbMonth}/GB-month`,
        });
    }
    lines.push({
        service: 'Azure Container Registry (Basic)',
        sku: 'Basic registry unit',
        monthlyUsd: +((r.acrBasicDay * HOURS) / 24).toFixed(2),
        notes: `LIVE ${r.region}: $${r.acrBasicDay}/day. Log Analytics ingestion and data transfer are NOT included`,
    });
    return lines;
}

// ---- fetching (opt-in) -------------------------------------------------------------------------------------------
const logger = new Logger('AzurePricing');
const TTL_MS = 24 * 3600 * 1000;
let cached: AzureRates | null = null;
let inflight: Promise<AzureRates | null> | null = null;

export function getLiveAzureRates(): AzureRates | null {
    if (!liveEnabled('azure')) return null;
    if (!cached || Date.now() - Date.parse(cached.fetchedAt) > 3 * TTL_MS) return null;
    return cached;
}
export function setLiveAzureRatesForTest(r: AzureRates | null) {
    cached = r;
}

async function query(filter: string): Promise<AzureItem[]> {
    const out: AzureItem[] = [];
    let url: string | null = `https://prices.azure.com/api/retail/prices?${new URLSearchParams({ $filter: filter })}`;
    for (let page = 0; url && page < 5; page++) {
        const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
        if (!res.ok) throw new Error(`Azure Retail Prices -> HTTP ${res.status}`);
        const body = (await res.json()) as { Items: AzureItem[]; NextPageLink?: string | null };
        out.push(...body.Items);
        url = body.NextPageLink && body.NextPageLink.startsWith('https://prices.azure.com/') ? body.NextPageLink : null;
    }
    return out;
}

export async function refreshAzureRates(region = process.env.AZURE_PRICING_REGION || 'eastus'): Promise<AzureRates | null> {
    if (!/^[a-z0-9]{3,30}$/.test(region)) {
        logger.warn(`invalid AZURE_PRICING_REGION "${region}"`);
        return null;
    }
    if (cached && cached.region === region && Date.now() - Date.parse(cached.fetchedAt) < TTL_MS) return cached;
    if (inflight !== null) return inflight;
    inflight = (async () => {
        try {
            const base = `armRegionName eq '${region}' and priceType eq 'Consumption'`;
            const sku = kubernetesNode()?.sku;
            const [ca, pg, acr, vm] = await Promise.all([
                query(`${base} and serviceName eq 'Azure Container Apps' and skuName eq 'Standard'`),
                query(
                    `${base} and serviceName eq 'Azure Database for PostgreSQL' and (contains(productName,'Flexible Server Burstable BS Series Compute') or productName eq 'Azure Database for PostgreSQL Flex Server Storage')`,
                ),
                query(`${base} and serviceName eq 'Container Registry' and skuName eq 'Basic'`),
                // one missing node price must not cost the other lines theirs
                sku ? query(`${base} and serviceName eq 'Virtual Machines' and armSkuName eq '${sku}'`).catch((): AzureItem[] => []) : [],
            ]);
            const rates = parseAzureRates(region, ca, pg, acr);
            if (!rates) {
                logger.warn('Azure prices fetched but expected meters were not found; keeping estimates');
                return cached;
            }
            const node = sku ? parseNodeHour(vm, sku) : null;
            if (node) rates.nodeHour = { [sku]: node };
            else if (sku) logger.warn(`no live price found for a ${sku} node; keeping the estimate`);
            cached = rates;
            logger.log(`live Azure prices loaded for ${region}`);
            return rates;
        } catch (e) {
            logger.warn(`live Azure pricing unavailable (${(e as Error).message}); keeping estimates`);
            return cached;
        } finally {
            inflight = null;
        }
    })();
    return inflight;
}

export function startAzurePricing(): void {
    if (!liveEnabled('azure')) return;
    void refreshAzureRates();
    // hourly, but prices younger than a day are kept: only a failed fetch is tried again sooner
    setInterval(() => void refreshAzureRates(), 3600 * 1000).unref();
}
