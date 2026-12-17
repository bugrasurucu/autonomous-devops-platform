import { metricsAuth } from './metrics-auth';

function call(token: string | undefined, authorization?: string) {
    const res: any = { code: 0, status: jest.fn((c: number) => ((res.code = c), res)), set: jest.fn(() => res), end: jest.fn() };
    const next = jest.fn();
    metricsAuth(token)({ headers: authorization ? { authorization } : {} } as any, res, next);
    return { passed: next.mock.calls.length === 1, code: res.code };
}

describe('metricsAuth', () => {
    it('leaves the endpoint open without METRICS_TOKEN', () => {
        expect(call(undefined).passed).toBe(true);
    });

    it('needs the exact bearer token when METRICS_TOKEN is set', () => {
        expect(call('s3cret-token', 'Bearer s3cret-token').passed).toBe(true);
        expect(call('s3cret-token', 'Bearer wrong')).toEqual({ passed: false, code: 401 });
        expect(call('s3cret-token')).toEqual({ passed: false, code: 401 });
    });
});
