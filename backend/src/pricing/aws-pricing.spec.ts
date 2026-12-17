import { parseAwsRates, priceAwsLines, getLiveAwsRates, setLiveAwsRatesForTest } from './aws-pricing';

// Minimal fixtures with the real AWS Price List shape (values copied from the live us-east-1 files).
const offer = (rows: Array<[string, string, Record<string, string>, number]>) => {
    const products: any = {},
        OnDemand: any = {};
    rows.forEach(([sku, family, attributes, price]) => {
        products[sku] = { productFamily: family, attributes };
        OnDemand[sku] = { [`${sku}.T`]: { priceDimensions: { [`${sku}.T.D`]: { pricePerUnit: { USD: String(price) } } } } };
    });
    return { products, terms: { OnDemand } } as any;
};
const ECS = offer([
    ['e1', 'Compute', { usagetype: 'USE1-Fargate-ARM-vCPU-Hours:perCPU' }, 0.03238],
    ['e2', 'Compute', { usagetype: 'USE1-Fargate-ARM-GB-Hours' }, 0.00356],
    ['e3', 'Compute', { usagetype: 'USE1-Fargate-vCPU-Hours:perCPU' }, 0.04048], // x86: must NOT be picked
]);
const ELB = offer([
    ['l1', 'Load Balancer-Application', { usagetype: 'Outposts-LoadBalancerUsage' }, 0.9],
    ['l2', 'Load Balancer-Application', { usagetype: 'LoadBalancerUsage' }, 0.0225],
    ['l3', 'Load Balancer-Application', { usagetype: 'LCUUsage' }, 0.008],
    ['l4', 'Load Balancer-Application', { usagetype: 'ReservedLCUUsage' }, 0.5],
]);
const rdsInst = (type: string, usage: string, opt: string, price: number): [string, string, Record<string, string>, number] => [
    `${type}-${usage}-${opt}`,
    'Database Instance',
    { instanceType: type, databaseEngine: 'PostgreSQL', deploymentOption: opt, usagetype: `${usage}:${type}` },
    price,
];
const RDS = offer([
    rdsInst('db.t4g.small', 'InstanceUsage', 'Single-AZ', 0.032),
    rdsInst('db.t4g.small', 'Multi-AZUsage', 'Multi-AZ', 0.065),
    rdsInst('db.t4g.micro', 'InstanceUsage', 'Single-AZ', 0.016),
    [
        's1',
        'Database Storage',
        { volumeType: 'General Purpose-GP3', deploymentOption: 'Single-AZ', databaseEngine: 'PostgreSQL', usagetype: 'RDS:GP3-Storage' },
        0.115,
    ],
    [
        's2',
        'Database Storage',
        { volumeType: 'General Purpose-GP3', deploymentOption: 'Multi-AZ', databaseEngine: 'PostgreSQL', usagetype: 'RDS:Multi-AZ-GP3-Storage' },
        0.23,
    ],
]);

describe('AWS live pricing', () => {
    it('extracts the ARM Fargate, ALB, Single-AZ PostgreSQL and gp3 rates and ignores look-alikes', () => {
        const r = parseAwsRates('us-east-1', ECS, ELB, RDS);
        expect(r).toMatchObject({ fargateArmVcpuHour: 0.03238, fargateArmGbHour: 0.00356, albHour: 0.0225, albLcuHour: 0.008, rdsGp3GbMonth: 0.115 });
        expect(r.rdsHour).toEqual({ 'db.t4g.small': 0.032, 'db.t4g.micro': 0.016 });
    });

    it('returns null (=> keep estimates) when an expected SKU is missing', () => {
        expect(parseAwsRates('us-east-1', offer([]), ELB, RDS)).toBeNull();
        expect(parseAwsRates('us-east-1', ECS, ELB, offer([]))).toBeNull();
    });

    it('prices production and development lines from rates (730 h/month)', () => {
        const r = parseAwsRates('us-east-1', ECS, ELB, RDS);
        const prod = priceAwsLines(r, 'production', true);
        expect(prod.map((l) => l.monthlyUsd)).toEqual([28.84, 25.66, 22.27]); // 2x(0.5*0.03238+1*0.00356)*730 | 0.032*730+20*0.115 | 730*(0.0225+0.008)
        const dev = priceAwsLines(r, 'development', true);
        expect(dev.map((l) => l.monthlyUsd)).toEqual([7.21, 13.98, 22.27]);
        expect(priceAwsLines(r, 'production', false)).toHaveLength(2);
        expect(prod.every((l) => l.notes.startsWith('LIVE') || l.notes.includes('LIVE'))).toBe(true);
    });

    it('serves rates only when LIVE_PRICING=aws and they are fresh', () => {
        const r = parseAwsRates('us-east-1', ECS, ELB, RDS);
        setLiveAwsRatesForTest(r);
        delete process.env.LIVE_PRICING;
        expect(getLiveAwsRates()).toBeNull();
        process.env.LIVE_PRICING = 'aws';
        expect(getLiveAwsRates()).toEqual(r);
        setLiveAwsRatesForTest({ ...r, fetchedAt: new Date(Date.now() - 4 * 24 * 3600 * 1000).toISOString() });
        expect(getLiveAwsRates()).toBeNull();
        setLiveAwsRatesForTest(null);
        delete process.env.LIVE_PRICING;
    });
});
