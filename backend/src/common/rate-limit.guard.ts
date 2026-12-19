import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, OnModuleDestroy } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';

/** Requests a minute for each signed-in user's changes, by plan. */
const PLAN_LIMITS: Record<string, number> = {
    free: 5000,
    starter: 10000,
    pro: 50000,
    enterprise: 500000,
};

/**
 * Requests a minute. Sign-in and the other brute-force targets are counted per client address in every environment;
 * in production everything else is counted per signed-in user (per address when signed out). Route guards have not
 * run yet when this does, so it reads the user from the bearer token itself. The client address survives a proxy
 * through the `trust proxy` setting (trust-proxy.ts). Counts live in Redis when REDIS_URL is set and answers, in
 * memory otherwise.
 */
@Injectable()
export class RateLimitGuard implements CanActivate, OnModuleDestroy {
    private redis: Redis | null = null;
    private redisAvailable = false;
    private memoryCounters = new Map<string, { count: number; expiresAt: number }>();

    constructor(private readonly jwt: JwtService) {
        const url = process.env.REDIS_URL;
        if (!url) return;
        try {
            const client = new Redis(url, {
                lazyConnect: true,
                maxRetriesPerRequest: 1,
                enableOfflineQueue: false,
                retryStrategy: () => null, // without Redis, count in memory instead of retrying forever
            });
            client.on('ready', () => {
                this.redisAvailable = true;
            });
            client.on('error', () => {
                this.redisAvailable = false;
            });
            client.connect().catch(() => {
                this.redisAvailable = false;
            });
            this.redis = client;
        } catch {
            this.redisAvailable = false;
        }
    }

    onModuleDestroy() {
        this.redis?.disconnect();
    }

    private static readonly AUTH_PATHS = [
        '/api/auth/login',
        '/api/auth/register',
        '/api/auth/2fa/verify',
        '/api/auth/2fa/disable',
        '/api/auth/change-password',
    ];
    private static readonly AUTH_LIMIT_PER_MIN = 20;
    private static readonly GET_LIMIT_PER_MIN = 1200;

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const request = context.switchToHttp().getRequest();
        if (!request?.url) return true;

        const ip = request.ip || request.socket?.remoteAddress || 'unknown';
        const path: string = String(request.url).split('?')[0];

        // 1) brute-force targets: a strict limit per address, never skipped (passwords and TOTP codes)
        if (request.method === 'POST' && RateLimitGuard.AUTH_PATHS.includes(path)) {
            await this.hit(`ratelimit:auth:${ip}:${path}`, RateLimitGuard.AUTH_LIMIT_PER_MIN);
            return true;
        }

        // 2) not metered: webhooks are signature-verified, probes are cheap
        if (path.startsWith('/api/billing/webhook') || path.startsWith('/api/health') || path.startsWith('/api/logs/stream')) {
            return true;
        }

        // 3) development, and calls from this machine: not metered, so dashboard polling is never throttled
        const isLoopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
        if (process.env.NODE_ENV !== 'production' || isLoopback) {
            return true;
        }

        // 4) production: reads get a generous budget, changes the user's plan limit; both per user when signed in,
        // so people behind one office address do not share a budget
        const user = this.userOf(request);
        const who = user ? `user:${user.id}` : `ip:${ip}`;
        if (request.method === 'GET') {
            await this.hit(`ratelimit:get:${who}`, RateLimitGuard.GET_LIMIT_PER_MIN);
            return true;
        }
        await this.hit(`ratelimit:${who}`, PLAN_LIMITS[user?.plan ?? 'free'] ?? PLAN_LIMITS.free);
        return true;
    }

    /** The user of a valid bearer token, or null: an invalid or forged token is counted by address. */
    private userOf(request: { headers?: Record<string, unknown> }): { id: string; plan?: string } | null {
        const header = request.headers?.authorization;
        if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
        try {
            const payload = this.jwt.verify<{ sub?: string; plan?: string }>(header.slice('Bearer '.length));
            return payload?.sub ? { id: payload.sub, plan: payload.plan } : null;
        } catch {
            return null;
        }
    }

    private async hit(key: string, limit: number, windowInSeconds = 60): Promise<void> {
        if (this.redis && this.redisAvailable) {
            try {
                const currentCount = await this.redis.incr(key);
                if (currentCount === 1) {
                    await this.redis.expire(key, windowInSeconds);
                }
                if (currentCount > limit) {
                    throw new HttpException('Too Many Requests. Please wait and try again.', HttpStatus.TOO_MANY_REQUESTS);
                }
                return;
            } catch (err) {
                if (err instanceof HttpException) throw err;
                this.redisAvailable = false;
            }
        }

        // in memory, when Redis is not set or not answering
        const now = Date.now();
        if (this.memoryCounters.size > 10_000) {
            for (const [k, v] of this.memoryCounters) if (now > v.expiresAt) this.memoryCounters.delete(k);
        }
        const entry = this.memoryCounters.get(key);
        if (!entry || now > entry.expiresAt) {
            this.memoryCounters.set(key, { count: 1, expiresAt: now + windowInSeconds * 1000 });
            return;
        }
        entry.count += 1;
        if (entry.count > limit) {
            throw new HttpException('Too Many Requests. Please wait and try again.', HttpStatus.TOO_MANY_REQUESTS);
        }
    }
}
