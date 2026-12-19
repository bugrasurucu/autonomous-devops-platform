import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Request, Response } from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { metricsAuth } from './common/metrics-auth';
import { trustProxySetting } from './common/trust-proxy';
import { startAwsPricing } from './pricing/aws-pricing';
import { startAzurePricing } from './pricing/azure-pricing';
import { startGcpPricing } from './pricing/gcp-pricing';

async function bootstrap() {
    const logger = new Logger('Bootstrap');
    // rawBody: the Stripe webhook verifies its signature against the raw payload
    const app = await NestFactory.create(AppModule, { rawBody: true });
    app.enableShutdownHooks();
    const http = app.getHttpAdapter().getInstance();
    // behind nginx or an ingress controller: read the client's address from X-Forwarded-For (see trust-proxy.ts)
    http.set('trust proxy', trustProxySetting(process.env.TRUST_PROXY));

    // JSON API only: no inline content to allow, so the strictest policy fits
    app.use(
        helmet({
            contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
            crossOriginResourcePolicy: { policy: 'same-site' },
        }),
    );

    // Prometheus scrapes this; with METRICS_TOKEN set it needs `Authorization: Bearer <token>`
    app.use('/api/metrics', metricsAuth(process.env.METRICS_TOKEN));

    const allowedOrigins = (process.env.FRONTEND_URL ?? 'http://localhost:3000').split(',').map((o) => o.trim());
    app.enableCors({
        // no Origin header (curl, server-to-server) is allowed; an unknown origin gets no CORS headers
        origin: (origin, cb) => cb(null, !origin || allowedOrigins.includes(origin)),
        methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
        credentials: true,
    });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.setGlobalPrefix('api');

    const about = (_req: Request, res: Response) =>
        res.json({
            service: 'Orbitron API',
            dashboard: allowedOrigins[0],
            health: '/api/health',
            readiness: '/api/health/ready',
            metrics: '/api/metrics',
        });
    http.get('/', about);
    http.get('/api', about);

    const port = Number(process.env.PORT ?? 3001);
    await app.listen(port);
    // no-ops unless LIVE_PRICING lists the provider; they refresh in the background and never block start-up
    startAwsPricing();
    startAzurePricing();
    startGcpPricing();
    logger.log(`API listening on http://localhost:${port}/api`);
}

void bootstrap();
