jest.mock('@kubernetes/client-node', () => ({
    KubeConfig: jest.fn().mockImplementation(() => ({ loadFromDefault: jest.fn(), makeApiClient: jest.fn() })),
}));
jest.mock('@google/genai', () => ({
    GoogleGenAI: jest.fn(),
}));

import { evaluateSecurityGate, calculateMultiCloudCostReport, verifyDockerfileAndBuildPlan } from './devops-engine';
import { CLOUD_PROVIDER_CATALOG, buildStructuredPlanDiff } from '../providers/cloud-provider.registry';
import {
    evaluateToolGuardrail,
    executeDeterministicAgentTool,
    runMultiStackBenchmarkSuite,
} from '../agents/agent-tools.registry';
import { encryptSecret, decryptSecret, signOAuthState, verifyOAuthState } from '../common/crypto.util';
import { AgentsService } from '../agents/agents.service';
import { CostMonitorService } from '../cost-monitor/cost-monitor.service';

describe('Orbitron Autonomous DevOps Engine & Multi-Cloud Verification Suite', () => {
    describe('Phase 0 — AES-256-GCM Encryption & Signed OAuth CSRF State', () => {
        const testSecret = 'orbitron-unit-test-encryption-key-32b';

        it('encrypts and decrypts secrets symmetrically using AES-256-GCM', () => {
            const plain = 'gho_secret_github_token_12345';
            const cipher = encryptSecret(plain, testSecret);
            expect(cipher.startsWith('v2:')).toBe(true);
            expect(decryptSecret(cipher, testSecret)).toBe(plain);
        });

        it('signs and verifies OAuth state with user binding', () => {
            const state = signOAuthState('usr_test_01', testSecret);
            const verifiedUserId = verifyOAuthState(state, testSecret);
            expect(verifiedUserId).toBe('usr_test_01');
        });
    });

    describe('Phase 1 & 2 — Security Gate, Multi-Cloud Cost Engine & OpenTofu Plan Diff', () => {
        const sampleFiles = [
            {
                name: 'Dockerfile',
                content: 'FROM node:20-alpine\nUSER orbitron\nEXPOSE 3000\nHEALTHCHECK CMD wget -qO- http://localhost:3000/api/health || exit 1\nCMD ["node","dist/main.js"]',
            },
            {
                name: 'terraform/main.tf',
                content: 'terraform {\n  required_providers {\n    aws = { source = "hashicorp/aws", version = "~> 5.0" }\n  }\n}\nresource "aws_db_instance" "db" {\n  storage_encrypted = true\n}',
            },
            {
                name: 'k8s/manifest.yaml',
                content: 'resources:\n  requests:\n    cpu: "250m"\n    memory: "256Mi"\n  limits:\n    cpu: "500m"\n    memory: "512Mi"\nreadinessProbe:\n  httpGet:\n    path: /api/health\n    port: 3000',
            },
            {
                name: '.github/workflows/orbitron-ci-cd.yml',
                content: 'permissions:\n  id-token: write\nsteps:\n  - name: Trivy\n    uses: aquasecurity/trivy-action@master',
            },
        ];

        it('passes deterministic security gate for hardened DevOps artifacts', () => {
            const report = evaluateSecurityGate(sampleFiles, 'aws');
            expect(report.status).toBe('PASSED');
            expect(report.score).toBeGreaterThanOrEqual(85);
            expect(report.failedCount).toBe(0);
        });

        it('computes multi-cloud cost comparison across AWS, GCP, Azure, and Kubernetes', () => {
            const cost = calculateMultiCloudCostReport('gcp', 'production', 150, ['postgresql']);
            expect(cost.selectedProvider).toBe('gcp');
            expect(cost.withinBudget).toBe(true);
            expect(cost.providerComparison.length).toBe(4);
        });

        it('generates structured OpenTofu plan diff with SHA-256 iacHash', () => {
            const diff = buildStructuredPlanDiff({
                provider: 'azure',
                projectName: 'orbitron-api',
                environment: 'production',
                region: 'azure-westeurope',
                hasDatabase: true,
                files: sampleFiles,
            });
            expect(diff.iacHash).toHaveLength(16);
            expect(diff.summary.add).toBeGreaterThanOrEqual(3);
            expect(CLOUD_PROVIDER_CATALOG.azure.id).toBe('azure');
        });

        it('verifies Dockerfile with Hadolint rules and computes deterministic OCI image digest', () => {
            const verification = verifyDockerfileAndBuildPlan(sampleFiles[0].content, 'orbitron-api', 3000);
            expect(verification.valid).toBe(true);
            expect(verification.imageDigest.startsWith('sha256:')).toBe(true);
            expect(verification.hadolintFindings.every((f) => f.status === 'PASSED')).toBe(true);
        });
    });

    describe('Phase 3 — Agent Tool Guardrails & 10-Stack Regression Benchmark', () => {
        it('blocks unauthorized or destructive production tool invocations without approval', () => {
            const unauthorized = evaluateToolGuardrail('finops-agent', 'cloud.destroy', { environment: 'production' });
            expect(unauthorized.allowed).toBe(false);

            const unapprovedDestroy = evaluateToolGuardrail('infra-agent', 'cloud.destroy', { environment: 'production' });
            expect(unapprovedDestroy.allowed).toBe(false);
            expect(unapprovedDestroy.requiresApproval).toBe(true);

            const approvedDestroy = evaluateToolGuardrail('infra-agent', 'cloud.destroy', {
                environment: 'production',
                approvedByHuman: true,
            });
            expect(approvedDestroy.allowed).toBe(true);
        });

        it('executes deterministic agent tools and passes 10-stack benchmark suite at 100%', () => {
            const planExec = executeDeterministicAgentTool('iac.plan', { provider: 'gcp', projectName: 'demo-service' });
            expect(planExec.output).toContain('OpenTofu Plan');

            const benchmark = runMultiStackBenchmarkSuite();
            expect(benchmark.totalArchetypes).toBe(10);
            expect(benchmark.passRatePercent).toBe(100);
        });

        it('validates multi-cloud provider catalog & keyless OIDC identity templates across AWS, GCP, Azure, and Kubernetes', () => {
            expect(CLOUD_PROVIDER_CATALOG.aws.keylessAuth.setupCliSnippet).toContain('sts.amazonaws.com');
            expect(CLOUD_PROVIDER_CATALOG.gcp.keylessAuth.setupCliSnippet).toContain('workload-identity-pools');
            expect(CLOUD_PROVIDER_CATALOG.azure.keylessAuth.setupCliSnippet).toContain('federated-credential');
            expect(CLOUD_PROVIDER_CATALOG.kubernetes.keylessAuth.setupCliSnippet).toContain('serviceaccount');
        });

        it('rejects tampered or forged OAuth CSRF state tokens', () => {
            const state = signOAuthState('usr_test_01', 'orbitron-unit-test-encryption-key-32b');
            const tamperedState = `${state}tampered`;
            expect(verifyOAuthState(tamperedState, 'orbitron-unit-test-encryption-key-32b')).toBeNull();
            expect(verifyOAuthState(state, 'wrong-encryption-key-for-verification')).toBeNull();
        });

        it('detects security gate violations when root user or unencrypted storage is present', () => {
            const insecureFiles = [
                {
                    name: 'Dockerfile',
                    content: 'FROM node:latest\nUSER root\nEXPOSE 3000\nCMD ["node","index.js"]',
                },
                {
                    name: 'terraform/main.tf',
                    content: 'resource "aws_db_instance" "db" {\n  storage_encrypted = false\n}',
                },
            ];
            const report = evaluateSecurityGate(insecureFiles, 'aws');
            expect(report.failedCount).toBeGreaterThanOrEqual(2);
            expect(report.status).toBe('BLOCKED');
        });

        it('flags budget overrun when multi-cloud estimated monthly cost exceeds user budget', () => {
            const overBudget = calculateMultiCloudCostReport('aws', 'production', 25, ['postgresql', 'redis']);
            expect(overBudget.withinBudget).toBe(false);
            expect(overBudget.monthlyTotalUsd).toBeGreaterThan(25);
        });
    });

    describe('Phase 4 — Unified Agent Fleet Wiring, BYOA Guardrails & Tenant Isolation', () => {
        it('permits non-destructive catalog tools for BYOA custom agents while blocking destructive tools and unknown destructive names', () => {
            const byoaScan = evaluateToolGuardrail('custom-soc2-auditor', 'security.scan', { environment: 'production' });
            expect(byoaScan.allowed).toBe(true);

            const byoaDestroy = evaluateToolGuardrail('custom-soc2-auditor', 'cloud.destroy', { environment: 'production', approvedByHuman: true });
            expect(byoaDestroy.allowed).toBe(false);

            const unknownDestructive = evaluateToolGuardrail('infra-agent', 'db.drop_tables', { environment: 'production' });
            expect(unknownDestructive.allowed).toBe(false);
        });

        it('executes cloud.destroy deterministically and includes bootstrap-agent in the 5-agent fleet', async () => {
            const destroyResult = executeDeterministicAgentTool('cloud.destroy', {
                provider: 'gcp',
                region: 'gcp-europe-west1',
                projectName: 'demo-api',
                environment: 'staging',
                approvedByHuman: true,
            });
            expect(destroyResult.output).toContain('OpenTofu Destroy');
            expect(destroyResult.metadata.destroyed).toBe(true);

            const mockPrisma: any = {
                agentConfig: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn().mockResolvedValue(null) },
                agentExecution: {
                    groupBy: jest.fn().mockResolvedValue([]),
                    create: jest.fn().mockResolvedValue({ id: 'exec-1' }),
                    update: jest.fn().mockResolvedValue({}),
                },
                auditLog: { create: jest.fn().mockResolvedValue({}) },
                apiKey: { findMany: jest.fn().mockResolvedValue([]) },
            };
            const mockEvents: any = { emit: jest.fn() };
            const mockKagent: any = {
                invokeAgent: jest.fn().mockImplementation(async (_id: string, _req: any, onStep: any) => {
                    onStep?.({ type: 'act', tool: 'repo.read_file', input: {}, output: 'ok', timestamp: new Date().toISOString(), durationMs: 50 }, 0);
                    return { sessionId: 's1', agentId: 'bootstrap-agent', status: 'completed', steps: [], result: 'Done', usage: { model: 'gemini-2.5-flash', inputTokens: 100, outputTokens: 50 } };
                }),
            };
            const mockTokenBudget: any = {
                selectModel: jest.fn().mockReturnValue('gemini-2.5-flash'),
                resolveModelWithinBudget: jest.fn().mockResolvedValue({ model: 'gemini-2.5-flash', downgraded: false, usagePct: 10 }),
                recordUsage: jest.fn().mockResolvedValue({}),
            };
            const mockTenants: any = {
                getOrCreateOrgForUser: jest.fn().mockResolvedValue({ id: 'org-12345678' }),
            };

            const agentsService = new AgentsService(mockPrisma, mockEvents, mockKagent, mockTokenBudget, mockTenants);
            const agents = await agentsService.getAgents('user-1');
            expect(agents.map((a) => a.id)).toEqual(
                expect.arrayContaining(['bootstrap-agent', 'infra-agent', 'finops-agent', 'pipeline-agent', 'sre-agent']),
            );

            const execRes = await agentsService.executeAgent('user-1', 'bootstrap-agent', {
                task: 'Inspect repo for deploy-1',
                deploymentId: 'deploy-1',
            });
            expect(execRes.status).toBe('completed');
            expect(execRes.toolCalls.length).toBe(1);
            expect(mockPrisma.agentExecution.create).toHaveBeenCalledTimes(1);
            expect(mockPrisma.auditLog.create).toHaveBeenCalledTimes(1);
        });

        it('enforces strict userId tenant isolation in OpenTelemetry traces exporter', async () => {
            const mockPrisma: any = {
                deployment: { findMany: jest.fn().mockResolvedValue([]) },
                agentExecution: { findMany: jest.fn().mockResolvedValue([]) },
                incident: { findMany: jest.fn().mockResolvedValue([]) },
            };
            const costMonitor = new CostMonitorService(mockPrisma, { emit: jest.fn() } as any, {} as any);
            await costMonitor.getOpenTelemetryTraces('tenant-user-42');
            expect(mockPrisma.agentExecution.findMany).toHaveBeenCalledWith(
                expect.objectContaining({ where: { userId: 'tenant-user-42' } }),
            );
        });
    });
});

describe('cost report live pricing', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pricing = require('./aws-pricing');
    afterEach(() => { pricing.setLiveAwsRatesForTest(null); delete process.env.LIVE_PRICING; });

    it('labels every line as an estimate when live pricing is off', () => {
        const r = calculateMultiCloudCostReport('aws', 'production', 200, ['postgresql']);
        expect(r.items.every((i) => i.source === 'estimate')).toBe(true);
        expect(r.livePriced).toBe(false);
    });

    it('prices AWS lines from live rates and leaves other providers as estimates', () => {
        process.env.LIVE_PRICING = 'aws';
        pricing.setLiveAwsRatesForTest({
            region: 'us-east-1', fetchedAt: new Date().toISOString(), fargateArmVcpuHour: 0.03238, fargateArmGbHour: 0.00356,
            albHour: 0.0225, albLcuHour: 0.008, rdsHour: { 'db.t4g.small': 0.032, 'db.t4g.micro': 0.016 }, rdsGp3GbMonth: 0.115,
        });
        const aws = calculateMultiCloudCostReport('aws', 'production', 200, ['postgresql']);
        expect(aws.items.map((i) => [i.source, i.monthlyUsd])).toEqual([['live', 28.84], ['live', 25.66], ['live', 22.27]]);
        expect(aws.monthlyTotalUsd).toBe(76.77);
        expect(aws.livePriced).toBe(true);
        expect(aws.providerComparison.find((p) => p.provider === 'aws')!.monthlyUsd).toBe(76.77);
        const gcp = calculateMultiCloudCostReport('gcp', 'production', 200, ['postgresql']);
        expect(gcp.livePriced).toBe(false);
        expect(gcp.items.every((i) => i.source === 'estimate')).toBe(true);
    });
});

describe('cost report live pricing (azure)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const az = require('./azure-pricing');
    afterEach(() => { az.setLiveAzureRatesForTest(null); delete process.env.LIVE_PRICING; });
    it('prices Azure lines live only when azure is listed, leaving AWS as estimates', () => {
        process.env.LIVE_PRICING = 'azure';
        az.setLiveAzureRatesForTest({ region: 'eastus', fetchedAt: new Date().toISOString(), containerVcpuIdleSec: 0.000003, containerGibIdleSec: 0.000003, pgB1msHour: 0.017, pgStorageGbMonth: 0.115, acrBasicDay: 0.1666 });
        const r = calculateMultiCloudCostReport('azure', 'production', 200, ['postgresql']);
        expect(r.items.map((i) => [i.source, i.monthlyUsd])).toEqual([['live', 23.65], ['live', 16.09], ['live', 5.07]]);
        expect(r.livePriced).toBe(true);
        expect(calculateMultiCloudCostReport('aws', 'production', 200, ['postgresql']).livePriced).toBe(false);
    });
});
