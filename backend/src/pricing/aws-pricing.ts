/**
 * Live AWS on-demand prices from AWS's PUBLIC Price List files (no account, no API key, free).
 *   https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/<Offer>/current/<region>/index.json
 * Parsing is pure (testable with fixtures); fetching is opt-in (LIVE_PRICING=aws) and cached in memory.
 * If a price cannot be found the report keeps its static ESTIMATE for that line and says so.
 */
import { Logger } from '@nestjs/common';
import { liveEnabled } from './live-pricing';

export interface AwsRates {
    region: string;
    fetchedAt: string;
    fargateArmVcpuHour: number;
    fargateArmGbHour: number;
    /** Linux/x86 Fargate (what the generated task definitions use); absent in older fixtures */
    fargateVcpuHour?: number;
    fargateGbHour?: number;
    albHour: number;
    albLcuHour: number;
    rdsHour: Record<string, number>; // db.t4g.small -> $/h (PostgreSQL, Single-AZ)
    rdsGp3GbMonth: number;
}

type PriceList = {
    products: Record<string, { productFamily?: string; attributes: Record<string, string> }>;
    terms: { OnDemand: Record<string, Record<string, { priceDimensions: Record<string, { pricePerUnit: { USD?: string } }> }>> };
};

const usd = (list: PriceList, sku: string): number | null => {
    for (const term of Object.values(list.terms?.OnDemand?.[sku] ?? {})) {
        for (const dim of Object.values(term.priceDimensions)) {
            const v = Number(dim.pricePerUnit.USD);
            if (Number.isFinite(v) && v > 0) return v;
        }
    }
    return null;
};

function find(list: PriceList, match: (a: Record<string, string>, family: string) => boolean): number | null {
    for (const [sku, p] of Object.entries(list.products)) {
        if (match(p.attributes, p.productFamily ?? '')) {
            const v = usd(list, sku);
            if (v !== null) return v;
        }
    }
    return null;
}

/** Pure: turn the three downloaded price lists into the few rates the cost model needs. */
export function parseAwsRates(region: string, ecs: PriceList, elb: PriceList, rds: PriceList): AwsRates | null {
    // usagetype prefix is the region code (USE1-, EUW1-, ...); match the ARM Fargate lines in this file only
    const fargateArmVcpuHour = find(ecs, (a, f) => f === 'Compute' && /Fargate-ARM-vCPU-Hours:perCPU$/.test(a.usagetype ?? ''));
    const fargateArmGbHour = find(ecs, (a, f) => f === 'Compute' && /Fargate-ARM-GB-Hours$/.test(a.usagetype ?? ''));
    const fargateVcpuHour = find(ecs, (a, f) => f === 'Compute' && /(^|-)Fargate-vCPU-Hours:perCPU$/.test(a.usagetype ?? ''));
    const fargateGbHour = find(ecs, (a, f) => f === 'Compute' && /(^|-)Fargate-GB-Hours$/.test(a.usagetype ?? ''));
    const albHour = find(
        elb,
        (a, f) => f === 'Load Balancer-Application' && /(^|-)LoadBalancerUsage$/.test(a.usagetype ?? '') && !/Outposts|TS-/.test(a.usagetype ?? ''),
    );
    const albLcuHour = find(
        elb,
        (a, f) => f === 'Load Balancer-Application' && /(^|-)LCUUsage$/.test(a.usagetype ?? '') && !/Outposts|Reserved/.test(a.usagetype ?? ''),
    );
    const rdsHour: Record<string, number> = {};
    for (const type of ['db.t4g.micro', 'db.t4g.small']) {
        const v = find(
            rds,
            (a, f) =>
                f === 'Database Instance' &&
                a.instanceType === type &&
                a.databaseEngine === 'PostgreSQL' &&
                a.deploymentOption === 'Single-AZ' &&
                /InstanceUsage:/.test(a.usagetype ?? ''),
        );
        if (v !== null) rdsHour[type] = v;
    }
    const rdsGp3GbMonth = find(
        rds,
        (a, f) =>
            f === 'Database Storage' &&
            a.volumeType === 'General Purpose-GP3' &&
            a.deploymentOption === 'Single-AZ' &&
            a.databaseEngine === 'PostgreSQL' &&
            /GP3-Storage$/.test(a.usagetype ?? ''),
    );
    if ([fargateArmVcpuHour, fargateArmGbHour, albHour, albLcuHour, rdsGp3GbMonth].some((v) => v === null) || Object.keys(rdsHour).length < 2) return null;
    return {
        region,
        fetchedAt: new Date().toISOString(),
        fargateArmVcpuHour: fargateArmVcpuHour,
        fargateArmGbHour: fargateArmGbHour,
        ...(fargateVcpuHour !== null && fargateGbHour !== null ? { fargateVcpuHour, fargateGbHour } : {}),
        albHour: albHour,
        albLcuHour: albLcuHour,
        rdsHour,
        rdsGp3GbMonth: rdsGp3GbMonth,
    };
}

const HOURS_PER_MONTH = 730;
export interface LivePricedLine {
    service: string;
    sku: string;
    monthlyUsd: number;
    notes: string;
}

/** Pure: AWS lines for the workload shape the cost model already describes, from live rates. */
export function priceAwsLines(r: AwsRates, env: string, hasDb: boolean): LivePricedLine[] {
    const prod = env === 'production';
    const tasks = prod ? 2 : 1,
        vcpu = prod ? 0.5 : 0.25,
        gb = prod ? 1 : 0.5;
    const fargate = tasks * HOURS_PER_MONTH * (vcpu * r.fargateArmVcpuHour + gb * r.fargateArmGbHour);
    const lines: LivePricedLine[] = [
        {
            service: 'AWS ECS Fargate (ARM64)',
            sku: `${tasks}x ${vcpu} vCPU, ${gb}GB RAM`,
            monthlyUsd: +fargate.toFixed(2),
            notes: `LIVE ${r.region} on-demand: $${r.fargateArmVcpuHour}/vCPU-h + $${r.fargateArmGbHour}/GB-h, ${HOURS_PER_MONTH} h/month`,
        },
    ];
    if (hasDb) {
        const type = prod ? 'db.t4g.small' : 'db.t4g.micro';
        lines.push({
            service: 'Amazon RDS PostgreSQL 16',
            sku: `${type} (Single-AZ), 20GB gp3`,
            monthlyUsd: +(HOURS_PER_MONTH * r.rdsHour[type] + 20 * r.rdsGp3GbMonth).toFixed(2),
            notes: `LIVE ${r.region} on-demand: $${r.rdsHour[type]}/h + $${r.rdsGp3GbMonth}/GB-month`,
        });
    }
    lines.push({
        service: 'Application Load Balancer',
        sku: 'ALB + 1 average LCU',
        monthlyUsd: +(HOURS_PER_MONTH * (r.albHour + r.albLcuHour)).toFixed(2),
        notes: `LIVE ${r.region} on-demand: $${r.albHour}/h + $${r.albLcuHour}/LCU-h. NAT gateway, data transfer and public IPv4 are NOT included`,
    });
    return lines;
}

// ---- fetching (opt-in) -------------------------------------------------------------------------------------------

const logger = new Logger('AwsPricing');
const TTL_MS = 24 * 3600 * 1000;
let cached: AwsRates | null = null;
let inflight: Promise<AwsRates | null> | null = null;

/** Latest live rates, or null when live pricing is off / not fetched yet / failed (callers fall back to estimates). */
export function getLiveAwsRates(): AwsRates | null {
    if (!liveEnabled('aws')) return null;
    if (!cached || Date.now() - Date.parse(cached.fetchedAt) > 3 * TTL_MS) return null; // never serve week-old prices as live
    return cached;
}

/** Test hook. */
export function setLiveAwsRatesForTest(r: AwsRates | null) {
    cached = r;
}

const offerUrl = (offer: string, region: string) => `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/${offer}/current/${region}/index.json`;

async function getJson(url: string): Promise<PriceList> {
    const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
    return (await res.json()) as PriceList;
}

export async function refreshAwsRates(region = process.env.PRICING_REGION || 'us-east-1'): Promise<AwsRates | null> {
    if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) {
        logger.warn(`invalid PRICING_REGION "${region}"`);
        return null;
    }
    if (cached && cached.region === region && Date.now() - Date.parse(cached.fetchedAt) < TTL_MS) return cached;
    if (inflight !== null) return inflight;
    inflight = (async () => {
        try {
            const [ecs, elb] = await Promise.all([getJson(offerUrl('AmazonECS', region)), getJson(offerUrl('AWSELB', region))]);
            const rds = await getJson(offerUrl('AmazonRDS', region)); // ~32 MB: fetched after the small ones, once a day
            const rates = parseAwsRates(region, ecs, elb, rds);
            if (!rates) {
                logger.warn('AWS price lists fetched but expected SKUs were not found; keeping estimates');
                return cached;
            }
            cached = rates;
            logger.log(`live AWS prices loaded for ${region}`);
            return rates;
        } catch (e) {
            logger.warn(`live AWS pricing unavailable (${(e as Error).message}); keeping estimates`);
            return cached;
        } finally {
            inflight = null;
        }
    })();
    return inflight;
}

/** Start background refresh when LIVE_PRICING=aws; never throws, never blocks start-up. */
export function startAwsPricing(): void {
    if (!liveEnabled('aws')) return;
    void refreshAwsRates();
    // hourly, but prices younger than a day are kept: only a failed fetch is tried again sooner
    setInterval(() => void refreshAwsRates(), 3600 * 1000).unref();
}
