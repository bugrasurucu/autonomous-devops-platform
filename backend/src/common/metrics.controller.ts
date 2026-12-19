import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { collectDefaultMetrics, register } from 'prom-client';

// Node.js process metrics (CPU, memory, event loop, GC) next to the API's own. Once per process: tests build the app more than once.
if (!register.getSingleMetric('process_cpu_user_seconds_total')) collectDefaultMetrics();

/** Prometheus scrape endpoint, /api/metrics. main.ts puts a bearer token in front of it when METRICS_TOKEN is set. */
@Controller('metrics')
export class MetricsController {
    @Get()
    async metrics(@Res() res: Response) {
        res.setHeader('Content-Type', register.contentType);
        res.send(await register.metrics());
    }
}
