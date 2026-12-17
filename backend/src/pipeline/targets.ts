import type { Provider } from './bundle/common';

/** Deployment targets offered in the UI; any valid region of the provider is accepted by the API. */
export const TARGETS: Array<{ provider: Provider; name: string; runtime: string; regions: string[]; localApply: boolean }> = [
    {
        provider: 'aws',
        name: 'AWS',
        runtime: 'ECS Fargate behind an Application Load Balancer, RDS for PostgreSQL when needed',
        regions: ['us-east-1', 'us-east-2', 'us-west-2', 'eu-west-1', 'eu-central-1', 'eu-north-1', 'ap-southeast-1', 'ap-northeast-1'],
        localApply: true,
    },
    {
        provider: 'gcp',
        name: 'Google Cloud',
        runtime: 'Cloud Run, Cloud SQL for PostgreSQL when needed',
        regions: ['us-central1', 'us-east1', 'europe-west1', 'europe-west3', 'europe-west4', 'asia-southeast1'],
        localApply: false,
    },
    {
        provider: 'azure',
        name: 'Azure',
        runtime: 'Container Apps, PostgreSQL flexible server when needed',
        regions: ['eastus', 'westus2', 'westeurope', 'northeurope', 'germanywestcentral', 'southeastasia'],
        localApply: false,
    },
    {
        provider: 'kubernetes',
        name: 'Kubernetes',
        runtime: 'Deployment, Service, HPA, PodDisruptionBudget and NetworkPolicy in your cluster',
        regions: ['default'],
        localApply: false,
    },
];

export const ENVIRONMENTS = ['production', 'staging', 'development'] as const;
