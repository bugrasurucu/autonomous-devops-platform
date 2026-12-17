import {
    applyInfrastructure,
    destroyInfrastructure,
    firstLine,
    localstackEndpoint,
    localstackOverride,
    planInfrastructure,
    provisionMode,
    summarizePlanJson,
    workspaceId,
} from './provision-runner';

describe('provision-runner', () => {
    const original = { ...process.env };
    afterEach(() => {
        process.env = { ...original };
    });

    it('is disabled unless PROVISION_MODE=localstack (no real-AWS mode exists)', () => {
        delete process.env.PROVISION_MODE;
        expect(provisionMode()).toBe('disabled');
        process.env.PROVISION_MODE = 'aws';
        expect(provisionMode()).toBe('disabled');
        process.env.PROVISION_MODE = 'localstack';
        expect(provisionMode()).toBe('localstack');
    });

    it('only accepts local emulator endpoints', () => {
        expect(localstackEndpoint({} as any)).toBe('http://localhost:4566');
        expect(localstackEndpoint({ LOCALSTACK_ENDPOINT: 'http://127.0.0.1:4566' } as any)).toBe('http://127.0.0.1:4566');
        expect(() => localstackEndpoint({ LOCALSTACK_ENDPOINT: 'https://s3.amazonaws.com' } as any)).toThrow();
        expect(() => localstackEndpoint({ LOCALSTACK_ENDPOINT: 'http://evil.example.com:4566' } as any)).toThrow();
        expect(() => localstackEndpoint({ LOCALSTACK_ENDPOINT: 'not a url' } as any)).toThrow();
    });

    it('sanitizes workspace ids against path traversal', () => {
        expect(workspaceId('DEP-123_a')).toBe('DEP-123_a');
        expect(workspaceId('../../etc/passwd')).toBe('etcpasswd');
        expect(() => workspaceId('../..')).toThrow();
        expect(() => workspaceId('')).toThrow();
    });

    it('generates an override that uses dummy credentials and the given endpoint only', () => {
        const hcl = localstackOverride('http://localhost:4566', 'eu-west-1');
        expect(hcl).toContain('access_key                  = "test"');
        expect(hcl).toContain('region                      = "eu-west-1"');
        expect(hcl).toContain('s3 = "http://localhost:4566"');
        expect(hcl).not.toMatch(/amazonaws\.com/);
    });

    it('summarizes a tofu plan JSON', () => {
        const json = JSON.stringify({
            resource_changes: [
                { address: 'a.b', change: { actions: ['create'] } },
                { address: 'c.d', change: { actions: ['update'] } },
                { address: 'e.f', change: { actions: ['delete'] } },
                { address: 'g.h', change: { actions: ['no-op'] } },
            ],
        });
        const s = summarizePlanJson(json);
        expect([s.create, s.update, s.delete]).toEqual([1, 1, 1]);
        expect(s.resources).toHaveLength(3);
        expect(summarizePlanJson('garbage')).toEqual({ create: 0, update: 0, delete: 0, resources: [] });
    });

    it('extracts the useful error line', () => {
        const out = 'OpenTofu encountered problems\n\nError: Argument definition required\n\n  on main.tf line 2:\nA single-line block cannot';
        expect(firstLine(out)).toContain('Error: Argument definition required');
    });

    describe('safety gates', () => {
        it('plan is a no-op when disabled', async () => {
            delete process.env.PROVISION_MODE;
            const r = await planInfrastructure('DEP-1', [{ name: 'main.tf', content: '' }]);
            expect(r.executed).toBe(false);
            expect(r.summary).toContain('disabled');
        });

        it('apply and destroy refuse without explicit approval, even when enabled', async () => {
            process.env.PROVISION_MODE = 'localstack';
            const a = await applyInfrastructure('DEP-1', [{ name: 'main.tf', content: '' }], false);
            const d = await destroyInfrastructure('DEP-1', false);
            expect(a.executed).toBe(false);
            expect(a.summary).toContain('approval');
            expect(d.executed).toBe(false);
            expect(d.summary).toContain('approval');
        });

        it('destroy reports nothing to do when no state exists', async () => {
            process.env.PROVISION_MODE = 'localstack';
            process.env.PROVISION_DATA_DIR = '/tmp/orbitron-nonexistent-' + Date.now();
            const d = await destroyInfrastructure('DEP-none', true);
            expect(d.executed).toBe(false);
        });
    });
});
