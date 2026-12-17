import { execFile as nodeExecFile } from 'child_process';
import * as http from 'http';
import * as https from 'https';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';

/**
 * Where "live" containers (`orbitron-live-*`) are run.
 *
 *  - remote-runner (RUNNER_URL set): the API talks to the small `runner` service over HTTP. Only the runner
 *    has the Docker socket; the API container has neither the socket nor a docker CLI, and the runner only
 *    accepts a fixed image, `orbitron-live-*` names, ports 4500-4899 and hard resource ceilings.
 *  - local-docker (default): the docker CLI on the machine the API runs on. For `npm run start:dev` on a
 *    developer machine; inside a container without the CLI it fails with a clear message instead of working.
 */
export interface ContainerInfo {
    id: string;
    running: boolean;
    startedAt: string;
    status: string;
    memBytes: number;
    nanoCpus: number;
}

export interface ContainerRuntime {
    readonly kind: 'local-docker' | 'remote-runner';
    start(opts: { name: string; port: number; html: string }): Promise<void>;
    remove(name: string): Promise<void>;
    inspect(name: string): Promise<ContainerInfo | null>;
    logs(name: string, tail?: number): Promise<string[]>;
    restart(name: string): Promise<void>;
    update(name: string, limits: { memoryMb?: number; cpus?: number }): Promise<void>;
}

export const LIVE_IMAGE = 'nginx:alpine';
export const PORT_MIN = 4500;
export const PORT_MAX = 4899;
export const MAX_MEMORY_MB = 2048;
export const MAX_CPUS = 4;
export const MAX_HTML_BYTES = 512 * 1024;

const NAME_RE = /^orbitron-live-[a-z0-9]{1,64}$/;

export function assertName(name: string): void {
    if (!NAME_RE.test(String(name))) throw new Error('Invalid container name');
}
export function assertStart(o: { name: string; port: number; html: string }): void {
    assertName(o.name);
    if (!Number.isInteger(o.port) || o.port < PORT_MIN || o.port > PORT_MAX) throw new Error(`Port must be ${PORT_MIN}-${PORT_MAX}`);
    if (typeof o.html !== 'string' || Buffer.byteLength(o.html) > MAX_HTML_BYTES) throw new Error('Invalid or oversized html');
}
export function assertLimits(l: { memoryMb?: number; cpus?: number }): void {
    if (l.memoryMb === undefined && l.cpus === undefined) throw new Error('Nothing to update');
    if (l.memoryMb !== undefined && !(Number.isInteger(l.memoryMb) && l.memoryMb >= 64 && l.memoryMb <= MAX_MEMORY_MB)) {
        throw new Error(`memoryMb must be 64-${MAX_MEMORY_MB}`);
    }
    if (l.cpus !== undefined && !(typeof l.cpus === 'number' && l.cpus >= 0.1 && l.cpus <= MAX_CPUS)) {
        throw new Error(`cpus must be 0.1-${MAX_CPUS}`);
    }
}

export type ScanTool = 'validate' | 'checkov' | 'hadolint';
export interface ScanOutcome {
    /** false = the job could not run at all (runner/scanner image unavailable) */
    available: boolean;
    code: number;
    stdout: string;
    stderr: string;
    timedOut?: boolean;
}
export const SCAN_TIMEOUT_MS = 200_000;
export const PROVISION_TIMEOUT_MS = 620_000;
export type ProvisionAction = 'plan' | 'apply' | 'destroy';

export type ExecFn = (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
const defaultExec: ExecFn = promisify(nodeExecFile) as unknown as ExecFn;

export class LocalDockerRuntime implements ContainerRuntime {
    readonly kind = 'local-docker' as const;
    constructor(private readonly exec: ExecFn = defaultExec) {}

    async start(o: { name: string; port: number; html: string }): Promise<void> {
        assertStart(o);
        const tmp = path.join(os.tmpdir(), `orbitron-index-${o.name}-${Date.now()}.html`);
        await fs.writeFile(tmp, o.html);
        try {
            await this.exec('docker', ['rm', '-f', o.name]).catch(() => undefined);
            await this.exec('docker', ['run', '-d', '--name', o.name, '-p', `${o.port}:80`, LIVE_IMAGE]);
            await this.exec('docker', ['cp', tmp, `${o.name}:/usr/share/nginx/html/index.html`]);
        } finally {
            await fs.unlink(tmp).catch(() => undefined);
        }
    }

    async remove(name: string): Promise<void> {
        assertName(name);
        await this.exec('docker', ['rm', '-f', name]).catch(() => undefined);
    }

    async inspect(name: string): Promise<ContainerInfo | null> {
        assertName(name);
        try {
            const { stdout } = await this.exec('docker', [
                'inspect', '--format',
                '{{.Id}}|{{.State.Running}}|{{.State.StartedAt}}|{{.State.Status}}|{{.HostConfig.Memory}}|{{.HostConfig.NanoCpus}}',
                name,
            ]);
            if (!stdout.trim()) return null;
            const [id, running, startedAt, status, mem, nano] = stdout.trim().split('|');
            return { id, running: running === 'true', startedAt, status, memBytes: Number(mem) || 0, nanoCpus: Number(nano) || 0 };
        } catch {
            return null;
        }
    }

    async logs(name: string, tail = 35): Promise<string[]> {
        assertName(name);
        try {
            const { stdout, stderr } = await this.exec('docker', ['logs', '--tail', String(Math.min(Math.max(1, Math.floor(tail)), 200)), name]);
            return `${stdout || ''}\n${stderr || ''}`.split('\n').map((l) => l.trim()).filter(Boolean);
        } catch {
            return [];
        }
    }

    async restart(name: string): Promise<void> {
        assertName(name);
        await this.exec('docker', ['restart', '-t', '10', name]);
    }

    async update(name: string, limits: { memoryMb?: number; cpus?: number }): Promise<void> {
        assertName(name);
        assertLimits(limits);
        const args = ['update'];
        if (limits.memoryMb !== undefined) args.push(`--memory=${limits.memoryMb}m`, `--memory-swap=${limits.memoryMb}m`);
        if (limits.cpus !== undefined) args.push(`--cpus=${limits.cpus}`);
        await this.exec('docker', [...args, name]);
    }
}

type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
    ok: boolean; status: number; json(): Promise<any>;
}>;

/**
 * Minimal JSON client on node:http(s). Global fetch gives up waiting for response headers after 300 s, which is
 * shorter than a provisioning job can legitimately take; this one only stops at the caller's abort signal.
 */
export const nodeHttpFetch: FetchFn = (url, init) =>
    new Promise((resolve, reject) => {
        const u = new URL(url);
        const mod = u.protocol === 'https:' ? https : http;
        const req = mod.request(u, { method: init.method, headers: init.headers }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                const status = res.statusCode ?? 0;
                resolve({ ok: status >= 200 && status < 300, status, json: async () => JSON.parse(text) });
            });
            res.on('error', reject);
        });
        req.on('error', reject);
        if (init.signal) {
            const onAbort = () => { req.destroy(Object.assign(new Error('aborted'), { name: 'AbortError' })); };
            if (init.signal.aborted) onAbort(); else init.signal.addEventListener('abort', onAbort, { once: true });
        }
        if (init.body) req.write(init.body);
        req.end();
    });

export class RemoteRunnerRuntime implements ContainerRuntime {
    readonly kind = 'remote-runner' as const;
    constructor(
        private readonly baseUrl: string,
        private readonly token: string,
        private readonly fetchFn: FetchFn = nodeHttpFetch,
        private readonly timeoutMs = 60_000,
    ) {
        if (!token) throw new Error('RUNNER_TOKEN is required when RUNNER_URL is set');
    }

    private async call(method: 'GET' | 'POST', route: string, body?: unknown, allow404 = false, timeoutMs = this.timeoutMs): Promise<any> {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
            const res = await this.fetchFn(`${this.baseUrl.replace(/\/+$/, '')}${route}`, {
                method,
                headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: ctrl.signal,
            });
            if (res.status === 404 && allow404) return null;
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(`runner ${route} failed (${res.status}): ${String(data?.error ?? 'unknown error').slice(0, 160)}`);
            return data;
        } catch (e: any) {
            if (e?.name === 'AbortError') throw new Error(`runner ${route} timed out`);
            throw e;
        } finally {
            clearTimeout(timer);
        }
    }

    async start(o: { name: string; port: number; html: string }) { assertStart(o); await this.call('POST', '/v1/start', o); }
    async remove(name: string) { assertName(name); await this.call('POST', '/v1/remove', { name }).catch(() => undefined); }
    async inspect(name: string): Promise<ContainerInfo | null> {
        assertName(name);
        try { return await this.call('GET', `/v1/inspect?name=${encodeURIComponent(name)}`, undefined, true); } catch { return null; }
    }
    async logs(name: string, tail = 35): Promise<string[]> {
        assertName(name);
        try {
            const r = await this.call('GET', `/v1/logs?name=${encodeURIComponent(name)}&tail=${Math.floor(tail)}`, undefined, true);
            return Array.isArray(r?.logs) ? r.logs : [];
        } catch { return []; }
    }
    /** Runs one scanner tool in an ephemeral, network-restricted job on the runner. */
    async scan(tool: ScanTool, files: Array<{ name: string; content: string }>): Promise<ScanOutcome> {
        try {
            const r = await this.call('POST', '/v1/scan', { tool, files }, false, SCAN_TIMEOUT_MS);
            return {
                available: r.available !== false,
                code: Number(r.code ?? 1),
                stdout: String(r.stdout ?? ''),
                stderr: String(r.stderr ?? ''),
                timedOut: Boolean(r.timedOut),
            };
        } catch (e: any) {
            return { available: false, code: 1, stdout: '', stderr: String(e?.message ?? e), timedOut: false };
        }
    }
    /** tofu plan/apply/destroy against LocalStack in an ephemeral job; the runner decides endpoint, network and credentials. */
    async provision(
        action: ProvisionAction,
        body: { deployId: string; files?: Array<{ name: string; content: string }>; region?: string; approved?: boolean },
    ): Promise<ScanOutcome> {
        try {
            const r = await this.call('POST', '/v1/provision', { action, ...body }, false, PROVISION_TIMEOUT_MS);
            return { available: r.available !== false, code: Number(r.code ?? 1), stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? ''), timedOut: Boolean(r.timedOut) };
        } catch (e: any) {
            return { available: false, code: 1, stdout: '', stderr: String(e?.message ?? e), timedOut: false };
        }
    }
    async restart(name: string) { assertName(name); await this.call('POST', '/v1/restart', { name }); }
    async update(name: string, limits: { memoryMb?: number; cpus?: number }) {
        assertName(name);
        assertLimits(limits);
        await this.call('POST', '/v1/update', { name, ...limits });
    }
}

let current: ContainerRuntime | null = null;

export function createContainerRuntime(env: NodeJS.ProcessEnv = process.env): ContainerRuntime {
    if (env.RUNNER_URL) return new RemoteRunnerRuntime(env.RUNNER_URL, env.RUNNER_TOKEN ?? '');
    return new LocalDockerRuntime();
}

export function getContainerRuntime(): ContainerRuntime {
    return (current ??= createContainerRuntime());
}

/** Test seam. */
export function setContainerRuntime(rt: ContainerRuntime | null): void {
    current = rt;
}
