import { createHash, timingSafeEqual } from 'crypto';
import type { NextFunction, Request, Response } from 'express';

/**
 * Guards /api/metrics with a bearer token when METRICS_TOKEN is set (Prometheus: `authorization.credentials`).
 * Without a token the endpoint stays open, which suits a private network but not the public internet.
 */
export function metricsAuth(token: string | undefined) {
    const want = token ? createHash('sha256').update(`Bearer ${token}`).digest() : null;
    return (req: Request, res: Response, next: NextFunction) => {
        if (!want) return next();
        const got = createHash('sha256')
            .update(String(req.headers.authorization ?? ''))
            .digest();
        if (timingSafeEqual(got, want)) return next();
        res.status(401).set('WWW-Authenticate', 'Bearer').end();
    };
}
