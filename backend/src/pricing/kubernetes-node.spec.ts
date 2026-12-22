import { estimateCost } from '../pipeline/cost';
import { type AzureItem, parseNodeHour, setLiveAzureRatesForTest } from './azure-pricing';
import { kubernetesNode, parseKubernetesNode } from './kubernetes-node';

const item = (over: Partial<AzureItem>): AzureItem => ({
    productName: 'Virtual Machines Dsv5 Series',
    skuName: 'Standard_D2s_v5',
    meterName: 'D2s v5',
    unitOfMeasure: '1 Hour',
    retailPrice: 0.096,
    type: 'Consumption',
    ...over,
});

const line = (environment = 'production') => estimateCost('kubernetes', environment, false, 20).lines[0];

describe('Kubernetes prices', () => {
    const env = { ...process.env };
    beforeEach(() => {
        delete process.env.KUBERNETES_NODE;
        delete process.env.LIVE_PRICING;
    });
    afterEach(() => {
        process.env = { ...env };
        setLiveAzureRatesForTest(null);
    });

    it('takes the Linux pay-as-you-go hour among the prices listed for a size', () => {
        const items = [
            item({ productName: 'Virtual Machines Dsv5 Series Windows', retailPrice: 0.188 }),
            item({ skuName: 'Standard_D2s_v5 Spot', meterName: 'D2s v5 Spot', retailPrice: 0.02 }),
            item({ skuName: 'Standard_D2s_v5 Low Priority', meterName: 'D2s v5 Low Priority', retailPrice: 0.019 }),
            item({}),
        ];
        expect(parseNodeHour(items, 'Standard_D2s_v5')).toBe(0.096);
        expect(parseNodeHour(items.slice(0, 3), 'Standard_D2s_v5')).toBeNull();
    });

    it.each([
        ['0.0832/2/8', { sku: null, hourUsd: 0.0832, vcpu: 2, gib: 8 }],
        ['Standard_D4s_v5/4/16', { sku: 'Standard_D4s_v5', hourUsd: null, vcpu: 4, gib: 16 }],
        ['0/2/8', null],
        ['1/0/8', null],
        ['m7g.large/2/8', null],
        ["Standard_D2' or 1 eq 1/2/8", null],
        ['0.08', null],
    ])('reads %s', (raw, node) => expect(parseKubernetesNode(raw)).toEqual(node));

    it('uses a common node when none is configured', () => expect(kubernetesNode({})).toMatchObject({ sku: 'Standard_D2s_v5', hourUsd: 0.096 }));

    it('charges the larger of the CPU and memory shares', () => {
        // 2 pods x 0.25 of 2 vCPU = 25%, more than 2 x 0.5 of 8 GiB = 12.5%
        expect(line()).toMatchObject({ monthlyUsd: 17.52, source: 'estimate' });
        process.env.KUBERNETES_NODE = '0.1/8/8';
        expect(line().monthlyUsd).toBe(9.13); // memory: 12.5% of 0.1 x 730
        expect(estimateCost('kubernetes', 'production', false, 5).withinBudget).toBe(false);
    });

    it('is live only with a live price for that size', () => {
        process.env.LIVE_PRICING = 'azure';
        const rates = {
            region: 'eastus',
            fetchedAt: new Date().toISOString(),
            containerVcpuIdleSec: 1,
            containerGibIdleSec: 1,
            pgB1msHour: 1,
            pgStorageGbMonth: 1,
            acrBasicDay: 1,
        };
        setLiveAzureRatesForTest(rates);
        expect(line().source).toBe('estimate');
        setLiveAzureRatesForTest({ ...rates, nodeHour: { Standard_D2s_v5: 0.2 } });
        expect(line()).toMatchObject({ source: 'live', monthlyUsd: 36.5 });
    });

    it('prices nothing, and says why, without a usable node', () => {
        for (const node of ['nonsense', 'Standard_D4s_v5/4/16']) {
            process.env.KUBERNETES_NODE = node;
            const r = estimateCost('kubernetes', 'production', false, 20);
            expect(r).toMatchObject({ lines: [], withinBudget: null });
            expect(r.excluded[0]).toMatch(/KUBERNETES_NODE|LIVE_PRICING/);
        }
    });
});
