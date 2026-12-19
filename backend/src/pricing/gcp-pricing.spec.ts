import { estimateCost } from '../pipeline/cost';
import { fetchGcpRates, GcpSku, gcpPricingStatus, getLiveGcpRates, parseGcpRates, setLiveGcpRatesForTest } from './gcp-pricing';

/** A catalog SKU in the shape the Cloud Billing Catalog API returns. */
function sku(
    description: string,
    unit: string,
    price: number,
    extra: Partial<GcpSku> & { free?: boolean; resourceGroup?: string; usageType?: string } = {},
): GcpSku {
    const units = Math.floor(price);
    const tiers = [{ startUsageAmount: 0, unitPrice: { currencyCode: 'USD', units: String(units), nanos: Math.round((price - units) * 1e9) } }];
    if (extra.free) tiers.unshift({ startUsageAmount: 0, unitPrice: { currencyCode: 'USD', units: '0', nanos: 0 } });
    return {
        description,
        category: { resourceFamily: 'ApplicationServices', resourceGroup: extra.resourceGroup ?? 'Compute', usageType: extra.usageType ?? 'OnDemand' },
        serviceRegions: extra.serviceRegions ?? ['us-central1'],
        pricingInfo: [{ pricingExpression: { usageUnit: unit, tieredRates: tiers } }],
    };
}

const RUN: GcpSku[] = [
    sku('Services CPU (Instance-based billing) in us-central1', 's', 0.000018, { free: true }),
    sku('Services Memory (Instance-based billing) in us-central1', 'GiBy.s', 0.000002, { free: true }),
    // other regions, request-based billing and commitments are not the rates the model uses
    sku('Services CPU (Instance-based billing) in europe-west1', 's', 0.000019, { serviceRegions: ['europe-west1'] }),
    sku('Services CPU (Request-based billing) in us-central1', 's', 0.000024),
    sku('Services CPU (Instance-based billing) in us-central1', 's', 0.0000149, { usageType: 'Commit1Yr' }),
];

const SQL: GcpSku[] = [
    sku('Cloud SQL for PostgreSQL: Zonal - vCPU in Americas', 'h', 0.0413),
    sku('Cloud SQL for PostgreSQL: Zonal - RAM in Americas', 'GiBy.h', 0.007),
    sku('Cloud SQL for PostgreSQL: Zonal - Micro instance in Americas', 'h', 0.0105, { resourceGroup: 'SQLGen2InstancesF1Micro' }),
    sku('Cloud SQL for PostgreSQL: Zonal - Standard storage in Americas', 'GiBy.mo', 0.17, { resourceGroup: 'SSD' }),
    // none of these may be picked: high availability, another engine, another edition, extended support, a commitment
    sku('Cloud SQL for PostgreSQL: Regional - vCPU in Americas', 'h', 0.0826),
    sku('Cloud SQL for MySQL: Zonal - vCPU in Americas', 'h', 0.0413),
    sku('Cloud SQL for PostgreSQL: Zonal - Enterprise Plus - vCPU in Americas', 'h', 0.0537),
    sku('Cloud SQL for PostgreSQL: Zonal - Extended support vCPU v13 in Americas', 'h', 0.1),
    sku('Commitment v1: Cloud SQL for PostgreSQL: Zonal - vCPU in Americas', 'h', 0.031, { usageType: 'Commit1Yr' }),
    sku('Cloud SQL for PostgreSQL: Zonal - vCPU in Belgium', 'h', 0.0454, { serviceRegions: ['europe-west1'] }),
];

describe('parseGcpRates', () => {
    it('reads the on-demand Cloud Run and Cloud SQL rates of the region, past the free tier', () => {
        const r = parseGcpRates('us-central1', RUN, SQL);
        expect(r.run).toEqual({ vcpuSecond: 0.000018, gibSecond: 0.000002 });
        expect(r.sql).toEqual({ vcpuHour: 0.0413, gbHour: 0.007, microHour: 0.0105, ssdGbMonth: 0.17 });
        expect(r.missing).toEqual([]);
    });

    it('converts the catalog units to the ones the model uses', () => {
        const sql = SQL.map((s) =>
            s.description.endsWith('vCPU in Americas') && !s.description.includes('Regional')
                ? sku(s.description, 'min', 0.0413 / 60, { usageType: s.category?.usageType })
                : s.description === 'Cloud SQL for PostgreSQL: Zonal - RAM in Americas'
                  ? sku(s.description, 'GBy.h', 0.007 / 1.073741824)
                  : s,
        );
        const r = parseGcpRates('us-central1', RUN, sql);
        // the catalog has nano-dollar precision, so a per-minute price comes back within a fraction of that
        expect(r.sql?.vcpuHour).toBeCloseTo(0.0413, 6);
        expect(r.sql?.gbHour).toBeCloseTo(0.007, 8);
    });

    it('keeps a rate an estimate when its SKU is missing, ambiguous, in an odd unit or far from the list price', () => {
        const r = parseGcpRates(
            'us-central1',
            [RUN[0], sku('Services Memory (Instance-based billing) in us-central1', 'GiBy', 0.0072)],
            [
                ...SQL.filter((s) => !s.description.includes('Micro')),
                sku('Cloud SQL for PostgreSQL: Zonal - RAM in Iowa', 'GiBy.h', 0.0071),
                sku('Cloud SQL for PostgreSQL: Zonal - Standard storage in Iowa', 'GiBy.mo', 1.7, { resourceGroup: 'SSD' }),
            ],
        );
        expect(r.run).toBeNull();
        expect(r.sql).toBeNull();
        expect(r.missing).toEqual([
            'Cloud Run memory: Services Memory (Instance-based billing) in us-central1: unexpected unit "GiBy"',
            'Cloud SQL memory: 2 different prices match, so none is used',
            'Cloud SQL db-f1-micro: no matching SKU',
            'Cloud SQL SSD storage: 2 different prices match, so none is used',
        ]);
        const far = parseGcpRates('us-central1', [RUN[0], sku('Services Memory (Instance-based billing) in us-central1', 'GiBy.s', 0.0002)], SQL);
        expect(far.missing).toEqual(['Cloud Run memory: 0.0002 is too far from the list price 0.000002']);
        expect(far.sql).not.toBeNull();
    });

    it('reads another region by its name', () => {
        const r = parseGcpRates('europe-west1', RUN, SQL);
        expect(r.run).toBeNull();
        expect(r.missing[0]).toBe('Cloud Run memory: no matching SKU');
        expect(r.sql).toBeNull();
    });
});

describe('fetchGcpRates', () => {
    const KEY = 'test-key-not-a-real-one';
    type Call = { url: string; headers: Record<string, string> };

    function catalog(status = 200) {
        const calls: Call[] = [];
        const pages: Record<string, unknown[]> = {
            services: [
                {
                    services: [
                        { serviceId: '6F81-5844-456A', displayName: 'Compute Engine' },
                        { serviceId: 'AAAA-1111-RUN0', displayName: 'Cloud Run' },
                    ],
                    nextPageToken: 'p2',
                },
                { services: [{ serviceId: 'BBBB-2222-SQL0', displayName: 'Cloud SQL' }] },
            ],
            'services/AAAA-1111-RUN0/skus': [{ skus: RUN }],
            'services/BBBB-2222-SQL0/skus': [{ skus: SQL.slice(0, 5), nextPageToken: 'p2' }, { skus: SQL.slice(5) }],
        };
        const fn = async (url: string, init: { headers: Record<string, string> }) => {
            calls.push({ url, headers: init.headers });
            const u = new URL(url);
            const path = u.pathname.replace('/v1/', '');
            const body = (pages[path] ?? [{}])[u.searchParams.get('pageToken') ? 1 : 0];
            return { ok: status === 200, status, json: async () => body };
        };
        return { fn, calls };
    }

    it('finds the services by name, follows every page, and sends the key only as a header', async () => {
        const c = catalog();
        const r = await fetchGcpRates('us-central1', KEY, c.fn);
        expect(r.run).not.toBeNull();
        expect(r.sql).toEqual({ vcpuHour: 0.0413, gbHour: 0.007, microHour: 0.0105, ssdGbMonth: 0.17 });
        expect(c.calls.map((x) => new URL(x.url).pathname)).toEqual([
            '/v1/services',
            '/v1/services',
            '/v1/services/AAAA-1111-RUN0/skus',
            '/v1/services/BBBB-2222-SQL0/skus',
            '/v1/services/BBBB-2222-SQL0/skus',
        ]);
        for (const x of c.calls) {
            expect(x.url).not.toContain(KEY);
            expect(x.headers['x-goog-api-key']).toBe(KEY);
        }
        expect(new URL(c.calls[2].url).searchParams.get('currencyCode')).toBe('USD');
    });

    it('a refused key fails with the status and nothing of the key', async () => {
        await expect(fetchGcpRates('us-central1', KEY, catalog(403).fn)).rejects.toThrow(/^Cloud Billing Catalog services -> HTTP 403$/);
    });
});

describe('live Google Cloud prices in the cost model', () => {
    const env = { ...process.env };
    afterEach(() => {
        process.env = { ...env };
        setLiveGcpRatesForTest(null);
    });
    const rates = () => ({ ...parseGcpRates('us-central1', RUN, SQL), run: { vcpuSecond: 0.00002, gibSecond: 0.000003 } });

    it('are used only with LIVE_PRICING=gcp and an API key', () => {
        setLiveGcpRatesForTest(rates());
        process.env.LIVE_PRICING = 'gcp';
        delete process.env.GCP_PRICING_API_KEY;
        expect(getLiveGcpRates()).toBeNull();
        expect(gcpPricingStatus()).toEqual({ enabled: true, keySet: false, live: false, region: null, fetchedAt: null });
        expect(estimateCost('gcp', 'production', true).lines.every((l) => l.source === 'estimate')).toBe(true);

        process.env.GCP_PRICING_API_KEY = 'k';
        expect(gcpPricingStatus()).toMatchObject({ enabled: true, keySet: true, live: true, region: 'us-central1' });
        const lines = estimateCost('gcp', 'production', true).lines;
        expect(lines.map((l) => [l.service, l.source])).toEqual([
            ['Cloud Run', 'live'],
            ['Cloud SQL for PostgreSQL 17', 'live'],
        ]);
        // 1 instance x 2,628,000 s x (1 vCPU x 0.00002 + 1 GiB x 0.000003)
        expect(lines[0].monthlyUsd).toBe(60.44);
        expect(lines[0].notes).toContain('$0.00002/vCPU-s + $0.000003/GiB-s');
    });

    it('keep a group an estimate when its rates were not found', () => {
        setLiveGcpRatesForTest({ ...rates(), sql: null });
        process.env.LIVE_PRICING = 'aws,gcp';
        process.env.GCP_PRICING_API_KEY = 'k';
        expect(estimateCost('gcp', 'staging', true).lines.map((l) => l.source)).toEqual(['live', 'estimate']);
    });
});
