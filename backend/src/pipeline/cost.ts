import { getLiveAwsRates } from '../pricing/aws-pricing';
import { getLiveAzureRates } from '../pricing/azure-pricing';
import { GCP_LIST_PRICES, getLiveGcpRates } from '../pricing/gcp-pricing';
import { kubernetesNode } from '../pricing/kubernetes-node';
import type { Provider } from './bundle/common';

/**
 * Monthly cost of exactly what the generated bundle provisions, line by line. Each line says whether its price is
 * LIVE (fetched from the provider's public price list) or an ESTIMATE (list price kept in this file). Usage-based
 * charges (data transfer, log ingestion, request volume) are listed as excluded instead of guessed.
 */
export interface CostLine {
    service: string;
    sku: string;
    monthlyUsd: number;
    source: 'live' | 'estimate';
    notes: string;
}
export interface CostReport {
    provider: Provider;
    environment: string;
    currency: 'USD';
    lines: CostLine[];
    monthlyUsd: number;
    excluded: string[];
    budgetUsd: number;
    /** null when there is no budget (0) or no priced lines */
    withinBudget: boolean | null;
    generatedAt: string;
}

const HOURS = 730;
const SECONDS = HOURS * 3600;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** List prices used when no live rate is available (USD; us-east-1 / comparable regions). */
export const LIST_PRICES = {
    aws: {
        fargateVcpuHour: 0.04048,
        fargateGbHour: 0.004445,
        albHour: 0.0225,
        albLcuHour: 0.008,
        natHour: 0.045,
        ipv4Hour: 0.005,
        kmsKeyMonth: 1,
        rdsHour: { 'db.t4g.micro': 0.016, 'db.t4g.small': 0.032 } as Record<string, number>,
        rdsGp3GbMonth: 0.115,
    },
    gcp: GCP_LIST_PRICES,
    azure: {
        appsVcpuIdleSecond: 0.000003,
        appsGibIdleSecond: 0.000003,
        pgB1msHour: 0.0207,
        pgD2dsV5Hour: 0.178,
        pgStorageGbMonth: 0.115,
        acrBasicDay: 0.167,
    },
};

/** Sizing the bundle generators use; bundle.spec.ts checks the two stay in step. */
export function sizing(provider: Provider, environment: string) {
    const prod = environment === 'production';
    switch (provider) {
        case 'aws':
            return {
                tasks: prod ? 2 : 1,
                vcpu: prod ? 0.5 : 0.25,
                memoryGb: prod ? 1 : 0.5,
                db: prod ? 'db.t4g.small' : 'db.t4g.micro',
                multiAz: prod,
                dbGb: 20,
            };
        case 'gcp':
            return { minInstances: prod ? 1 : 0, vcpu: 1, memoryGib: prod ? 1 : 0.5, db: prod ? 'db-custom-1-3840' : 'db-f1-micro', regional: prod, dbGb: 10 };
        case 'azure':
            return {
                minReplicas: prod ? 1 : 0,
                vcpu: prod ? 0.5 : 0.25,
                memoryGib: prod ? 1 : 0.5,
                db: prod ? 'GP_Standard_D2ds_v5' : 'B_Standard_B1ms',
                dbGb: 32,
            };
        default:
            return { replicas: prod ? 2 : 1, requestVcpu: prod ? 0.25 : 0.1, requestGib: prod ? 0.5 : 0.25 };
    }
}

function awsLines(environment: string, hasPostgres: boolean): { lines: CostLine[]; excluded: string[] } {
    const s = sizing('aws', environment) as ReturnType<typeof sizing> & {
        tasks: number;
        vcpu: number;
        memoryGb: number;
        db: string;
        multiAz: boolean;
        dbGb: number;
    };
    const live = getLiveAwsRates();
    const p = LIST_PRICES.aws;
    const lines: CostLine[] = [];
    const fv = live?.fargateVcpuHour ?? p.fargateVcpuHour;
    const fg = live?.fargateGbHour ?? p.fargateGbHour;
    const fargateLive = Boolean(live?.fargateVcpuHour && live?.fargateGbHour);
    lines.push({
        service: 'ECS Fargate (Linux/x86)',
        sku: `${s.tasks} task${s.tasks > 1 ? 's' : ''} x ${s.vcpu} vCPU / ${s.memoryGb} GB`,
        monthlyUsd: r2(s.tasks * HOURS * (s.vcpu * fv + s.memoryGb * fg)),
        source: fargateLive ? 'live' : 'estimate',
        notes: `$${fv}/vCPU-h + $${fg}/GB-h${fargateLive ? ` (${live.region})` : ''}`,
    });
    const alb = live?.albHour ?? p.albHour;
    const lcu = live?.albLcuHour ?? p.albLcuHour;
    lines.push({
        service: 'Application Load Balancer',
        sku: 'ALB, 1 average LCU',
        monthlyUsd: r2(HOURS * (alb + lcu)),
        source: live ? 'live' : 'estimate',
        notes: `$${alb}/h + $${lcu}/LCU-h`,
    });
    lines.push({
        service: 'NAT gateway',
        sku: '1 gateway',
        monthlyUsd: r2(HOURS * p.natHour),
        source: 'estimate',
        notes: `$${p.natHour}/h; processed data billed separately`,
    });
    lines.push({
        service: 'Public IPv4 addresses',
        sku: '3 (load balancer x2, NAT x1)',
        monthlyUsd: r2(3 * HOURS * p.ipv4Hour),
        source: 'estimate',
        notes: `$${p.ipv4Hour}/h each`,
    });
    lines.push({
        service: 'KMS key',
        sku: '1 customer managed key',
        monthlyUsd: p.kmsKeyMonth,
        source: 'estimate',
        notes: 'API requests mostly within the free tier',
    });
    if (hasPostgres) {
        const rate = live?.rdsHour?.[s.db] ?? p.rdsHour[s.db];
        const gb = live?.rdsGp3GbMonth ?? p.rdsGp3GbMonth;
        const factor = s.multiAz ? 2 : 1;
        lines.push({
            service: 'RDS for PostgreSQL 17',
            sku: `${s.db}${s.multiAz ? ', Multi-AZ' : ''}, ${s.dbGb} GB gp3`,
            monthlyUsd: r2(factor * (HOURS * rate + s.dbGb * gb)),
            source: live?.rdsHour?.[s.db] ? 'live' : 'estimate',
            notes: `$${rate}/h + $${gb}/GB-month${s.multiAz ? ', doubled for the standby' : ''}`,
        });
    }
    return { lines, excluded: ['data transfer out', 'NAT processed data', 'CloudWatch log ingestion and storage', 'ECR image storage'] };
}

function gcpLines(environment: string, hasPostgres: boolean): { lines: CostLine[]; excluded: string[] } {
    const s = sizing('gcp', environment) as { minInstances: number; vcpu: number; memoryGib: number; db: string; regional: boolean; dbGb: number };
    const p = LIST_PRICES.gcp;
    const live = getLiveGcpRates();
    const run = live?.run ?? null;
    const sql = live?.sql ?? null;
    const cpu = run?.vcpuSecond ?? p.runVcpuSecond;
    const mem = run?.gibSecond ?? p.runGibSecond;
    const lines: CostLine[] = [
        {
            service: 'Cloud Run',
            sku: s.minInstances
                ? `${s.minInstances} always-on instance (${s.vcpu} vCPU / ${s.memoryGib} GiB)`
                : `scale to zero (${s.vcpu} vCPU / ${s.memoryGib} GiB per instance)`,
            monthlyUsd: r2(s.minInstances * SECONDS * (s.vcpu * cpu + s.memoryGib * mem)),
            source: run ? 'live' : 'estimate',
            notes: s.minInstances
                ? `instance-based billing, $${cpu}/vCPU-s + $${mem}/GiB-s for the minimum instance; the monthly free tier is not counted`
                : 'billed only while instances run',
        },
    ];
    if (hasPostgres) {
        const hourly = s.db === 'db-f1-micro' ? (sql?.microHour ?? p.sqlMicroHour) : (sql?.vcpuHour ?? p.sqlVcpuHour) + 3.75 * (sql?.gbHour ?? p.sqlGbHour);
        const ssd = sql?.ssdGbMonth ?? p.sqlSsdGbMonth;
        const factor = s.regional ? 2 : 1;
        lines.push({
            service: 'Cloud SQL for PostgreSQL 17',
            sku: `${s.db}${s.regional ? ', high availability' : ''}, ${s.dbGb} GB SSD`,
            monthlyUsd: r2(factor * (HOURS * hourly + s.dbGb * ssd)),
            source: sql ? 'live' : 'estimate',
            notes: `$${r2(hourly * 1000) / 1000}/h + $${ssd}/GB-month${s.regional ? ', doubled for the standby' : ''}`,
        });
    }
    return {
        lines,
        excluded: [
            'Cloud Run request and active CPU time beyond the minimum instance',
            'Artifact Registry storage over 0.5 GB',
            'Cloud Logging over the free allotment',
            'egress',
        ],
    };
}

function azureLines(environment: string, hasPostgres: boolean): { lines: CostLine[]; excluded: string[] } {
    const s = sizing('azure', environment) as { minReplicas: number; vcpu: number; memoryGib: number; db: string; dbGb: number };
    const live = getLiveAzureRates();
    const p = LIST_PRICES.azure;
    const cpu = live?.containerVcpuIdleSec ?? p.appsVcpuIdleSecond;
    const mem = live?.containerGibIdleSec ?? p.appsGibIdleSecond;
    const lines: CostLine[] = [
        {
            service: 'Container Apps',
            sku: s.minReplicas
                ? `${s.minReplicas} warm replica (${s.vcpu} vCPU / ${s.memoryGib} GiB)`
                : `scale to zero (${s.vcpu} vCPU / ${s.memoryGib} GiB per replica)`,
            monthlyUsd: r2(s.minReplicas * SECONDS * (s.vcpu * cpu + s.memoryGib * mem)),
            source: live ? 'live' : 'estimate',
            notes: s.minReplicas
                ? `idle rate $${cpu}/vCPU-s + $${mem}/GiB-s; active time and the monthly free grant not modelled`
                : 'billed only while replicas run',
        },
        {
            service: 'Container Registry',
            sku: 'Basic',
            monthlyUsd: r2(((live?.acrBasicDay ?? p.acrBasicDay) * HOURS) / 24),
            source: live ? 'live' : 'estimate',
            notes: `$${live?.acrBasicDay ?? p.acrBasicDay}/day`,
        },
    ];
    if (hasPostgres) {
        const isB1 = s.db === 'B_Standard_B1ms';
        const rate = isB1 ? (live?.pgB1msHour ?? p.pgB1msHour) : p.pgD2dsV5Hour;
        const gb = live?.pgStorageGbMonth ?? p.pgStorageGbMonth;
        lines.push({
            service: 'Database for PostgreSQL flexible server',
            sku: `${s.db}, ${s.dbGb} GB`,
            monthlyUsd: r2(HOURS * rate + s.dbGb * gb),
            source: isB1 && live ? 'live' : 'estimate',
            notes: `$${rate}/h + $${gb}/GB-month`,
        });
    }
    return { lines, excluded: ['Log Analytics ingestion', 'active Container Apps time and requests', 'egress'] };
}

const KUBERNETES_EXCLUDED = ['the control plane', 'ingress or load balancer', 'databases', 'autoscaling above the minimum replicas', 'egress'];

function kubernetesLines(environment: string): { lines: CostLine[]; excluded: string[] } {
    const s = sizing('kubernetes', environment) as { replicas: number; requestVcpu: number; requestGib: number };
    const node = kubernetesNode();
    if (!node) return { lines: [], excluded: ['the workload itself: KUBERNETES_NODE is not in the form price/vCPU/GiB'] };
    const live = node.sku ? getLiveAzureRates()?.nodeHour?.[node.sku] : undefined;
    const hour = live ?? node.hourUsd;
    if (!hour) return { lines: [], excluded: [`the workload itself: no price is known for a ${node.sku} node (set LIVE_PRICING=azure)`] };
    const share = s.replicas * Math.max(s.requestVcpu / node.vcpu, s.requestGib / node.gib);
    const what = `${node.sku ?? 'your'} node (${node.vcpu} vCPU / ${node.gib} GiB)`;
    return {
        lines: [
            {
                service: 'Share of a cluster node',
                sku: `${s.replicas} pod${s.replicas > 1 ? 's' : ''} x ${s.requestVcpu} vCPU / ${s.requestGib} GiB requested`,
                monthlyUsd: r2(HOURS * hour * share),
                source: live ? 'live' : 'estimate',
                notes: `${r2(share * 100)}% of a ${what} at $${hour}/h; idle capacity is not counted`,
            },
        ],
        excluded: KUBERNETES_EXCLUDED,
    };
}

export function estimateCost(provider: Provider, environment: string, hasPostgres: boolean, budgetUsd = 0): CostReport {
    const env = (environment || 'production').toLowerCase();
    const { lines, excluded } =
        provider === 'aws'
            ? awsLines(env, hasPostgres)
            : provider === 'gcp'
              ? gcpLines(env, hasPostgres)
              : provider === 'azure'
                ? azureLines(env, hasPostgres)
                : kubernetesLines(env);
    const monthlyUsd = r2(lines.reduce((n, l) => n + l.monthlyUsd, 0));
    return {
        provider,
        environment: env,
        currency: 'USD',
        lines,
        monthlyUsd,
        excluded,
        budgetUsd,
        withinBudget: budgetUsd > 0 && lines.length > 0 ? monthlyUsd <= budgetUsd : null,
        generatedAt: new Date().toISOString(),
    };
}

/** The same workload priced on every cloud target, cheapest first. */
export function compareProviders(environment: string, hasPostgres: boolean): Array<{ provider: Provider; monthlyUsd: number; live: boolean }> {
    return (['aws', 'gcp', 'azure'] as Provider[])
        .map((p) => {
            const r = estimateCost(p, environment, hasPostgres);
            return { provider: p, monthlyUsd: r.monthlyUsd, live: r.lines.some((l) => l.source === 'live') };
        })
        .sort((a, b) => a.monthlyUsd - b.monthlyUsd);
}
