import { Counter, Gauge, Histogram, register } from 'prom-client';

/** Metrics on the default registry, served at /api/metrics. Reused when a module is loaded twice (tests). */
function metric<T>(name: string, make: () => T): T {
    return (register.getSingleMetric(name) as T | undefined) ?? make();
}

export const deploymentsTotal = metric(
    'orbitron_deployments_total',
    () => new Counter({ name: 'orbitron_deployments_total', help: 'Pipeline runs by how they ended', labelNames: ['provider', 'environment', 'result'] }),
);

export const stageSeconds = metric(
    'orbitron_pipeline_stage_seconds',
    () =>
        new Histogram({
            name: 'orbitron_pipeline_stage_seconds',
            help: 'Time spent in each pipeline stage',
            labelNames: ['stage', 'status'],
            buckets: [0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600, 900],
        }),
);

export const deploymentCostUsd = metric(
    'orbitron_deployment_cost_usd',
    () =>
        new Gauge({
            name: 'orbitron_deployment_cost_usd',
            help: 'Estimated monthly cost of a deployment',
            labelNames: ['deploy_id', 'provider', 'environment'],
        }),
);

export const releaseUp = metric(
    'orbitron_release_up',
    () => new Gauge({ name: 'orbitron_release_up', help: '1 when the release answered its last probe, 0 when not', labelNames: ['deploy_id'] }),
);

export const remediationsTotal = metric(
    'orbitron_remediations_total',
    () => new Counter({ name: 'orbitron_remediations_total', help: 'Automatic recovery attempts by action and outcome', labelNames: ['action', 'result'] }),
);
