import { parseAzureRates, priceAzureLines, getLiveAzureRates, setLiveAzureRatesForTest, AzureItem } from './azure-pricing';
import { liveEnabled } from './live-pricing';

const it_ = (skuName: string, meterName: string, productName: string, retailPrice: number, unitOfMeasure: string, type = 'Consumption'): AzureItem => ({
    skuName,
    meterName,
    productName,
    retailPrice,
    unitOfMeasure,
    type,
});
// values copied from the live eastus API
const CA = [
    it_('Standard', 'Standard vCPU Idle Usage', 'Azure Container Apps', 0.000003, '1 Second'),
    it_('Standard', 'Standard vCPU Active Usage', 'Azure Container Apps', 0.000024, '1 Second'), // must NOT be picked
    it_('Standard', 'Standard Memory Idle Usage', 'Azure Container Apps', 0.000003, '1 GiB Second'),
];
const PG = [
    it_('B2ms', 'B2ms vCore', 'Azure Database for PostgreSQL Flexible Server Burstable BS Series Compute', 0.136, '1 Hour'),
    it_('B1MS', 'B1MS', 'Azure Database for PostgreSQL Flexible Server Burstable BS Series Compute', 0.017, '1 Hour'),
    it_('Storage', 'Storage Data Stored', 'Azure Database for PostgreSQL Flex Server Storage', 0.115, '1 GB/Month'),
    it_('Premium SSD v2 Storage', 'Premium SSD v2 Storage Data Stored', 'Azure Database for PostgreSQL Flex Server Storage', 0.115, '1 GiB/Month'),
];
const ACR = [it_('Basic', 'Data Stored', 'Container Registry', 0.1, '1 GB/Month'), it_('Basic', 'Basic Registry Unit', 'Container Registry', 0.1666, '1/Day')];

describe('Azure live pricing', () => {
    it('extracts idle container rates, B1ms, flexible-server storage and ACR Basic', () => {
        expect(parseAzureRates('eastus', CA, PG, ACR)).toMatchObject({
            containerVcpuIdleSec: 0.000003,
            containerGibIdleSec: 0.000003,
            pgB1msHour: 0.017,
            pgStorageGbMonth: 0.115,
            acrBasicDay: 0.1666,
        });
    });
    it('returns null when a meter is missing or only a Reservation price exists', () => {
        expect(parseAzureRates('eastus', [], PG, ACR)).toBeNull();
        expect(
            parseAzureRates(
                'eastus',
                CA,
                PG,
                ACR.map((i) => ({ ...i, type: 'Reservation' })),
            ),
        ).toBeNull();
    });
    it('prices production and development lines', () => {
        const r = parseAzureRates('eastus', CA, PG, ACR);
        // 2 replicas x 2.628M s x (0.5+1) x 3e-6 = 23.65 | 730*0.017 + 32*0.115 = 16.09 | 0.1666*730/24 = 5.07
        expect(priceAzureLines(r, 'production', true).map((l) => l.monthlyUsd)).toEqual([23.65, 16.09, 5.07]);
        expect(priceAzureLines(r, 'development', true).map((l) => l.monthlyUsd)).toEqual([5.91, 16.09, 5.07]);
        expect(priceAzureLines(r, 'production', false)).toHaveLength(2);
    });
    it('LIVE_PRICING is a comma list; Azure rates are served only when listed', () => {
        const r = parseAzureRates('eastus', CA, PG, ACR);
        setLiveAzureRatesForTest(r);
        process.env.LIVE_PRICING = 'aws';
        expect(liveEnabled('azure')).toBe(false);
        expect(getLiveAzureRates()).toBeNull();
        process.env.LIVE_PRICING = 'aws, Azure';
        expect(liveEnabled('azure') && liveEnabled('aws')).toBe(true);
        expect(getLiveAzureRates()).toEqual(r);
        setLiveAzureRatesForTest(null);
        delete process.env.LIVE_PRICING;
    });
});
