import { HttpException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { ExecutionContext } from '@nestjs/common';
import { RateLimitGuard } from './rate-limit.guard';

const jwt = new JwtService({ secret: 'test-jwt-secret' });
const forger = new JwtService({ secret: 'not-the-secret' });

function ctx(req: Record<string, unknown>): ExecutionContext {
    return { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
}

/** Sends `n` requests and returns how many got through before the first 429. */
async function allowed(guard: RateLimitGuard, req: Record<string, unknown>, n: number): Promise<number> {
    for (let i = 0; i < n; i++) {
        try {
            await guard.canActivate(ctx(req));
        } catch (e) {
            if (e instanceof HttpException && e.getStatus() === 429) return i;
            throw e;
        }
    }
    return n;
}

describe('RateLimitGuard', () => {
    const env = { ...process.env };
    let guard: RateLimitGuard;

    beforeEach(() => {
        delete process.env.REDIS_URL; // count in memory: never touch a Redis that happens to run here
        process.env.NODE_ENV = 'production';
        guard = new RateLimitGuard(jwt);
    });
    afterEach(() => {
        guard.onModuleDestroy();
        process.env = { ...env };
    });

    it('allows 20 sign-in attempts a minute per address, in every environment', async () => {
        process.env.NODE_ENV = 'development';
        const login = { method: 'POST', url: '/api/auth/login', ip: '203.0.113.7' };
        expect(await allowed(guard, login, 25)).toBe(20);
        // another client, and another brute-force target, have their own count
        expect(await allowed(guard, { ...login, ip: '203.0.113.8' }, 1)).toBe(1);
        expect(await allowed(guard, { ...login, url: '/api/auth/2fa/verify' }, 1)).toBe(1);
    });

    it('counts changes per signed-in user against the plan in the token', async () => {
        const office = { method: 'POST', url: '/api/deployments', ip: '198.51.100.20' };
        const alice = { ...office, headers: { authorization: `Bearer ${jwt.sign({ sub: 'alice', plan: 'free' })}` } };
        const bob = { ...office, headers: { authorization: `Bearer ${jwt.sign({ sub: 'bob', plan: 'starter' })}` } };
        expect(await allowed(guard, alice, 5001)).toBe(5000);
        // same address, another user: a budget of their own, at their plan's limit
        expect(await allowed(guard, bob, 10001)).toBe(10000);
    });

    it('counts a forged or missing token by address at the free limit', async () => {
        const req = { method: 'POST', url: '/api/deployments', ip: '198.51.100.30' };
        const forged = { ...req, headers: { authorization: `Bearer ${forger.sign({ sub: 'alice', plan: 'enterprise' })}` } };
        expect(await allowed(guard, forged, 5001)).toBe(5000);
        expect(await allowed(guard, req, 1)).toBe(0);
    });

    it('gives reads their own budget and leaves probes, webhooks, development and local calls alone', async () => {
        const read = { method: 'GET', url: '/api/deployments', ip: '198.51.100.40' };
        expect(await allowed(guard, read, 1201)).toBe(1200);
        expect(await allowed(guard, { ...read, url: '/api/health/ready' }, 1500)).toBe(1500);
        expect(await allowed(guard, { method: 'POST', url: '/api/billing/webhook', ip: read.ip }, 6000)).toBe(6000);
        expect(await allowed(guard, { ...read, ip: '127.0.0.1' }, 1500)).toBe(1500);
        process.env.NODE_ENV = 'development';
        expect(await allowed(guard, read, 1500)).toBe(1500);
    });
});
