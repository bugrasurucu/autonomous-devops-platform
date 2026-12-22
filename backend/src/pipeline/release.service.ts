import { Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Deployment } from '../generated/prisma/client';
import { containerNameFor, remediateContainer, RemediationResult } from '../incidents/remediation';
import { PrismaService } from '../prisma/prisma.service';
import { parseAllDocuments } from 'yaml';
import { ContainerRuntime, getContainerRuntime, NO_RUNNER, PORT_MAX, PORT_MIN, ProbeResult, ReleasePlatform } from '../runtime/container-runtime';
import { parseTrivyImage } from '../tools/scanners';
import type { Bundle } from './bundle';
import { toCheck } from './checks';
import { DOCKERIGNORE } from './bundle/dockerfile';
import { publicReadToken, type RepoAnalysis } from './repo-analyzer';
import type { Check, ReleaseEntry, ReleaseState, StageStatus } from './types';

export interface ReleaseOutcome {
    status: StageStatus;
    summary: string;
    checks: Check[];
    release: ReleaseState | null;
    /** build log tail or container logs, for the reliability agent's diagnosis */
    evidence?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const firstLine = (text: string) =>
    String(text ?? '')
        .split('\n')
        .map((l) => l.trim())
        .find(Boolean)
        ?.slice(0, 200) ?? 'no output';

/** The generated Kubernetes manifests of a bundle as objects, for the runner to check and apply. */
export function bundleManifests(bundle: Bundle): unknown[] {
    return bundle.files
        .filter((f) => f.path.startsWith('k8s/') && /\.ya?ml$/.test(f.path))
        .flatMap((f) =>
            parseAllDocuments(f.content).map((doc) => {
                if (doc.errors.length) throw new Error(`${f.path} is not valid YAML: ${doc.errors[0].message}`);
                return doc.toJSON() as unknown;
            }),
        )
        .filter((o) => o !== null && typeof o === 'object');
}
/** A release answers when the port accepts HTTP and does not return a server error. */
export const healthy = (p: ProbeResult) => p.reachable && p.status !== null && p.status < 500;

/**
 * Builds a deployment's repository on the runner, runs it, and proves it answers over HTTP. A deployment with the
 * Kubernetes target is applied to the runner's cluster from its generated manifests when the runner has one, and
 * runs as a container otherwise. Keeps the images of earlier releases so a bad release can be rolled back to the
 * last one that answered.
 */
@Injectable()
export class ReleaseService {
    private readonly logger = new Logger(ReleaseService.name);
    /** how long a new container gets to start answering */
    startupMs = Number(process.env.RELEASE_STARTUP_MS) || 90_000;
    probeEveryMs = 3_000;

    constructor(
        private readonly prisma: PrismaService,
        @Optional() private readonly events?: EventEmitter2,
    ) {}

    runtime(): ContainerRuntime {
        return getContainerRuntime();
    }

    publicUrl(port: number): string {
        return `http://${process.env.RELEASE_PUBLIC_HOST || 'localhost'}:${port}`;
    }

    /** The deployment keeps its port across releases; new ones get the first free port in the range. */
    async allocatePort(d: Deployment): Promise<number> {
        const own = (d.release as unknown as ReleaseState | null)?.port;
        if (own) return own;
        const others = await this.prisma.deployment.findMany({ where: { NOT: { id: d.id } }, select: { release: true } });
        const used = new Set(others.map((o) => (o.release as unknown as ReleaseState | null)?.port).filter(Boolean));
        const span = PORT_MAX - PORT_MIN + 1;
        let seed = 0;
        for (const ch of d.deployId) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
        for (let i = 0; i < span; i++) {
            const port = PORT_MIN + ((seed + i) % span);
            if (!used.has(port)) return port;
        }
        throw new Error('No free release port left (4500-4899)');
    }

    async waitHealthy(port: number, rt = this.runtime()): Promise<ProbeResult> {
        const deadline = Date.now() + this.startupMs;
        let last: ProbeResult = { reachable: false, status: null, ms: 0 };
        while (Date.now() < deadline) {
            last = await rt.probe(port);
            if (healthy(last)) return last;
            await sleep(this.probeEveryMs);
        }
        return last;
    }

    private async save(d: Deployment, state: ReleaseState) {
        await this.prisma.deployment.update({ where: { id: d.id }, data: { release: state as any } });
        this.events?.emit('deployment.updated', { userId: d.userId, deployId: d.deployId, status: d.status, release: state.status });
    }

    private lastHealthyImage(state: ReleaseState | null, except?: string | null): string | null {
        const hit = [...(state?.history ?? [])].reverse().find((h) => h.result === 'healthy' && h.image !== except);
        return hit?.image ?? null;
    }

    async release(d: Deployment, token: string | null): Promise<ReleaseOutcome> {
        const rt = this.runtime();
        const analysis = d.analysis as unknown as RepoAnalysis | null;
        const bundle = d.bundle as unknown as Bundle | null;
        const notRun = (summary: string): ReleaseOutcome => ({
            status: 'skipped',
            summary,
            checks: [{ id: 'release', tool: 'runner', executed: false, ok: null, blocking: false, summary }],
            release: (d.release as unknown as ReleaseState | null) ?? null,
        });
        if (rt.kind === 'none') return notRun(NO_RUNNER);
        if (!analysis || !bundle) return notRun('No analysis or bundle to release');
        if (bundle.dockerfile.origin === 'missing') return notRun(`No Dockerfile: ${bundle.dockerfile.reason ?? 'the stack is not supported yet'}`);

        // the Kubernetes target goes to the runner's cluster when it has one; the check below says when it does not
        const caps = await rt.capabilities();
        // a runner kept for real AWS accounts: the app runs there, not here
        if (!caps.release && caps.cloud) return notRun('This runner applies infrastructure and does not run releases (RUNNER_RELEASE is off)');
        const platform: ReleasePlatform = d.provider === 'kubernetes' && caps.kubernetes ? 'kubernetes' : 'docker';
        let manifests: unknown[] | undefined;
        if (platform === 'kubernetes') {
            try {
                manifests = bundleManifests(bundle);
            } catch (e: any) {
                return notRun(String(e?.message ?? e));
            }
        }
        const clusterNote: Check | null =
            d.provider === 'kubernetes' && platform === 'docker'
                ? {
                      id: 'cluster',
                      tool: 'kubectl apply',
                      executed: false,
                      ok: null,
                      blocking: false,
                      summary:
                          'The runner has no Kubernetes cluster (RUNNER_KUBERNETES is off), so the manifests were not applied; the app ran as a container.',
                  }
                : null;

        const previous = (d.release as unknown as ReleaseState | null) ?? null;
        const port = await this.allocatePort(d);
        const container = containerNameFor(d.deployId);
        const tag = (d.commit ? d.commit.slice(0, 12) : `r${Date.now().toString(36)}`).toLowerCase();
        const state: ReleaseState = {
            container,
            port,
            containerPort: analysis.port,
            image: previous?.image ?? null,
            status: 'building',
            url: null,
            platform,
            namespace: platform === 'kubernetes' ? `orbitron-${container.slice('orbitron-live-'.length)}` : undefined,
            history: previous?.history ?? [],
        };
        await this.save(d, state);

        const generated = bundle.files.find((f) => f.path === 'Dockerfile' && f.origin === 'generated');
        const ignore = bundle.files.find((f) => f.path === '.dockerignore' && f.origin === 'generated');
        const t0 = Date.now();
        let res;
        try {
            res = await rt.release({
                name: container,
                host: analysis.host,
                repo: analysis.repo,
                ref: d.commit ?? analysis.ref,
                directory: analysis.directory || undefined,
                tag,
                port,
                containerPort: analysis.port,
                token: analysis.host !== 'github' ? undefined : (token ?? (analysis.private === false ? (publicReadToken() ?? undefined) : undefined)),
                dockerfile: generated?.content,
                dockerignore: ignore ? DOCKERIGNORE : undefined,
                ...(platform === 'kubernetes' ? { platform, manifests } : {}),
            });
        } catch (e: any) {
            const summary = String(e?.message ?? e).slice(0, 300);
            state.status = previous?.status === 'healthy' ? previous.status : 'build-failed';
            state.image = previous?.image ?? null;
            await this.save(d, { ...state, log: summary });
            return {
                status: 'failed',
                summary,
                checks: [{ id: 'build', tool: 'docker build', executed: false, ok: false, blocking: true, summary, durationMs: Date.now() - t0 }],
                release: state,
            };
        }

        const cluster = res.platform === 'kubernetes';
        if (res.namespace) state.namespace = res.namespace;
        const checks: Check[] = [
            {
                id: 'build',
                tool: 'docker build',
                executed: true,
                ok: res.ok || res.stage !== 'build',
                blocking: true,
                summary:
                    res.ok || res.stage !== 'build'
                        ? `built ${res.image} from the ${res.dockerfile} Dockerfile in ${res.buildSeconds}s`
                        : `build ${res.timedOut ? 'timed out' : 'failed'} after ${res.buildSeconds}s`,
                durationMs: Date.now() - t0,
            },
        ];
        // Trivy on the built image: reported for the approver, never blocking; NOT RUN when no scan result came back
        if (res.ok || res.stage !== 'build') checks.push(toCheck('trivy', parseTrivyImage(res.imageScan), false, res.imageScan?.ms));
        if (clusterNote) checks.push(clusterNote);
        if (cluster && res.stage !== 'build') {
            const applied = res.stage === 'rollout' || res.stage === 'run';
            checks.push({
                id: 'apply',
                tool: 'kubectl apply',
                executed: res.stage !== 'load',
                ok: applied,
                blocking: true,
                summary: applied
                    ? `applied ${res.objects ?? 'the'} objects to namespace ${res.namespace}${res.loadedInto ? `, the image loaded into ${res.loadedInto}` : ''}`
                    : res.stage === 'load'
                      ? `the image did not reach the cluster: ${firstLine(res.log)}`
                      : `kubectl apply failed: ${firstLine(res.log)}`,
            });
            if (applied) {
                checks.push({
                    id: 'rollout',
                    tool: 'kubectl rollout',
                    executed: true,
                    ok: res.ok,
                    blocking: true,
                    summary: res.ok ? `pods ready in ${res.rolloutSeconds}s` : `pods not ready after ${res.rolloutSeconds}s`,
                    durationMs: (res.rolloutSeconds ?? 0) * 1000,
                });
            }
        }
        const last = () => checks[checks.length - 1];

        // the build, the image load or the apply failed: nothing new runs, the previous release (if any) keeps running
        if (!res.ok && res.stage !== 'rollout') {
            const built = res.stage !== 'build';
            const entry: ReleaseEntry = { image: res.image, commit: d.commit, at: new Date().toISOString(), result: built ? 'not-applied' : 'build-failed' };
            const kept = previous?.status === 'healthy';
            const next: ReleaseState = {
                ...state,
                status: kept ? 'healthy' : built ? 'unhealthy' : 'build-failed',
                image: previous?.image ?? null,
                url: kept ? previous.url : null,
                log: res.log,
                history: [...state.history, entry].slice(-10),
            };
            await this.save(d, next);
            return {
                status: 'failed',
                summary: `${last().summary}${kept ? '; the previous release keeps running' : ''}`,
                checks,
                release: next,
                evidence: res.log,
            };
        }

        state.status = 'starting';
        state.image = res.image;
        state.dockerfile = res.dockerfile;
        state.buildSeconds = res.buildSeconds;
        await this.save(d, state);

        // a rollout whose pods never became ready is not probed: there is nothing new to answer
        let probeCheck: Check | null = null;
        if (res.ok) {
            const probe = await this.waitHealthy(port, rt);
            probeCheck = {
                id: 'probe',
                tool: 'HTTP probe',
                executed: true,
                ok: healthy(probe),
                blocking: true,
                summary: probe.reachable
                    ? `GET / answered ${probe.status} in ${probe.ms} ms${cluster ? ' through the port-forward' : ''}`
                    : `no HTTP answer on port ${analysis.port} within ${Math.round(this.startupMs / 1000)}s`,
            };
            checks.push(probeCheck);
            state.lastProbe = { at: new Date().toISOString(), reachable: probe.reachable, status: probe.status, ms: probe.ms };
            if (healthy(probe)) {
                state.status = 'healthy';
                state.url = this.publicUrl(port);
                state.history = [...state.history, { image: res.image, commit: d.commit, at: new Date().toISOString(), result: 'healthy' as const }].slice(-10);
                await this.save(d, state);
                return { status: 'passed', summary: `running ${cluster ? `in namespace ${state.namespace} ` : ''}at ${state.url}`, checks, release: state };
            }
        }

        const logs = cluster && !res.ok ? res.log : (await rt.logs(container, 80)).join('\n');
        state.history = [...state.history, { image: res.image, commit: d.commit, at: new Date().toISOString(), result: 'unhealthy' as const }].slice(-10);
        const fallback = this.lastHealthyImage(state, res.image);
        if (fallback) {
            await rt.run({ name: container, image: fallback, port, containerPort: previous?.containerPort ?? analysis.port, platform: res.platform });
            const back = await this.waitHealthy(port, rt);
            state.image = fallback;
            state.status = healthy(back) ? 'healthy' : 'unhealthy';
            state.url = healthy(back) ? this.publicUrl(port) : null;
            state.history.push({ image: fallback, commit: null, at: new Date().toISOString(), result: 'rolled-back' });
            await this.save(d, { ...state, log: logs.slice(-6000) });
            const rolled: Check = {
                id: 'rollback',
                tool: 'rollback',
                executed: true,
                ok: healthy(back),
                blocking: false,
                summary: `rolled back to ${fallback}: ${healthy(back) ? 'answering again' : 'still not answering'}`,
            };
            checks.push(rolled);
            return {
                status: 'failed',
                summary: `new release did not answer; ${rolled.summary}`,
                checks,
                release: state,
                evidence: logs,
            };
        }
        state.status = 'unhealthy';
        await this.save(d, { ...state, log: logs.slice(-6000) });
        return { status: 'failed', summary: (probeCheck ?? last()).summary, checks, release: state, evidence: logs };
    }

    /** Runs an earlier image of this deployment again (default: the last one that answered before the current). */
    async rollback(d: Deployment, image?: string): Promise<{ ok: boolean; summary: string; release: ReleaseState }> {
        const rt = this.runtime();
        const state = d.release as unknown as ReleaseState | null;
        if (!state) throw new Error('This deployment has not been released');
        const target = image ?? this.lastHealthyImage(state, state.image);
        if (!target) throw new Error('There is no earlier healthy release to roll back to');
        if (!state.history.some((h) => h.image === target)) throw new Error('That image is not a release of this deployment');
        await rt.run({ name: state.container, image: target, port: state.port, containerPort: state.containerPort, platform: state.platform });
        const probe = await this.waitHealthy(state.port, rt);
        const ok = healthy(probe);
        const next: ReleaseState = {
            ...state,
            image: target,
            status: ok ? 'healthy' : 'unhealthy',
            url: ok ? this.publicUrl(state.port) : null,
            lastProbe: { at: new Date().toISOString(), reachable: probe.reachable, status: probe.status, ms: probe.ms },
            history: [...state.history, { image: target, commit: null, at: new Date().toISOString(), result: 'rolled-back' as const }].slice(-10),
        };
        await this.save(d, next);
        return { ok, summary: ok ? `rolled back to ${target}; answering` : `rolled back to ${target}, but it does not answer`, release: next };
    }

    /** Restart (or more memory after an out-of-memory kill), then verify with a probe. */
    async heal(d: Deployment): Promise<RemediationResult & { probe: ProbeResult | null }> {
        const state = d.release as unknown as ReleaseState | null;
        if (!state) return { executed: false, ok: null, action: null, container: null, summary: 'not released', probe: null };
        const rt = this.runtime();
        const info = await rt.inspect(state.container);
        const action = info?.oomKilled ? 'raise_memory' : 'restart';
        const result = info ? await remediateContainer(d.deployId, action, rt) : await this.restartMissing(d, state, rt);
        const probe = result.executed ? await this.waitHealthy(state.port, rt) : null;
        const ok = Boolean(probe && healthy(probe));
        await this.save(d, {
            ...state,
            status: ok ? 'healthy' : 'unhealthy',
            url: ok ? this.publicUrl(state.port) : null,
            lastProbe: probe ? { at: new Date().toISOString(), reachable: probe.reachable, status: probe.status, ms: probe.ms } : state.lastProbe,
        });
        return {
            ...result,
            ok: result.executed ? ok : result.ok,
            summary: `${result.summary}${probe ? `; probe ${healthy(probe) ? `answered ${probe.status}` : 'still failing'}` : ''}`,
            probe,
        };
    }

    /** The container is gone (removed by hand, host restarted): start the current image again. */
    private async restartMissing(d: Deployment, state: ReleaseState, rt: ContainerRuntime): Promise<RemediationResult> {
        if (!state.image)
            return { executed: false, ok: null, action: 'restart', container: state.container, summary: 'container is gone and no image is recorded' };
        try {
            await rt.run({ name: state.container, image: state.image, port: state.port, containerPort: state.containerPort, platform: state.platform });
            return {
                executed: true,
                ok: true,
                action: 'restart',
                container: state.container,
                summary:
                    state.platform === 'kubernetes'
                        ? `the port-forward was gone; rolled out ${state.image} and forwarded again`
                        : `container was gone; started ${state.image} again`,
            };
        } catch (e: any) {
            return {
                executed: true,
                ok: false,
                action: 'restart',
                container: state.container,
                summary: `could not start ${state.image}: ${String(e?.message ?? e).slice(0, 160)}`,
            };
        }
    }

    async stop(d: Deployment) {
        const state = d.release as unknown as ReleaseState | null;
        if (!state) return null;
        await this.runtime().remove(state.container, false, state.platform);
        const next: ReleaseState = { ...state, status: 'stopped', url: null };
        await this.save(d, next);
        return next;
    }

    /** Removes the container (and the namespace of a Kubernetes release) and every image built for the deployment. */
    async removeAll(d: Deployment) {
        const state = d.release as unknown as ReleaseState | null;
        if (!state) return;
        await this.runtime().remove(state.container, true, state.platform);
    }

    async probe(d: Deployment): Promise<ProbeResult | null> {
        const state = d.release as unknown as ReleaseState | null;
        return state ? this.runtime().probe(state.port) : null;
    }

    async logs(d: Deployment, tail = 100): Promise<string[]> {
        const state = d.release as unknown as ReleaseState | null;
        return state ? this.runtime().logs(state.container, tail) : [];
    }
}
