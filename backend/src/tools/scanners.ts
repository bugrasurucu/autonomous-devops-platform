import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { getContainerRuntime, RemoteRunnerRuntime, ScanOutcome } from '../runtime/container-runtime';

const execFileAsync = promisify(execFile);

export interface ArtifactFile {
    name: string;
    content: string;
}

export interface ExternalToolResult {
    tool: string;
    /** true only when the real binary was found and actually ran */
    executed: boolean;
    ok: boolean | null;
    summary: string;
    details?: Record<string, unknown>;
}

const MAX_FILES = 50;
const MAX_FILE_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 180_000;

/** Resolves a binary on PATH (no shell). Returns null when it is not installed. */
export function findBinary(names: string[], searchPath = process.env.PATH ?? ''): string | null {
    for (const dir of searchPath.split(path.delimiter).filter(Boolean)) {
        for (const name of names) {
            const candidate = path.join(dir, name);
            try {
                fs.accessSync(candidate, fs.constants.X_OK);
                if (fs.statSync(candidate).isFile()) return candidate;
            } catch {
                /* keep looking */
            }
        }
    }
    return null;
}

/** Only relative, non-traversing paths are accepted; anything else is dropped. */
export function sanitizeArtifactPath(name: string): string | null {
    if (typeof name !== 'string' || !name || name.includes('\0')) return null;
    const normalized = path.posix.normalize(name.replace(/\\/g, '/'));
    if (normalized.startsWith('/') || normalized === '..' || normalized.startsWith('../')) return null;
    return normalized;
}

const MAX_TOTAL_BYTES = 4 * 1024 * 1024;

/** Validates names/sizes once, for both the local and the runner path. */
export function selectArtifacts(files: ArtifactFile[]): ArtifactFile[] {
    const out: ArtifactFile[] = [];
    let total = 0;
    for (const file of (files ?? []).slice(0, MAX_FILES)) {
        const rel = sanitizeArtifactPath(file?.name);
        if (!rel || typeof file.content !== 'string') continue;
        const bytes = Buffer.byteLength(file.content);
        if (bytes > MAX_FILE_BYTES || total + bytes > MAX_TOTAL_BYTES) continue;
        total += bytes;
        out.push({ name: rel, content: file.content });
    }
    return out;
}

function writeArtifacts(files: ArtifactFile[]): { dir: string; written: string[] } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitron-tool-'));
    const written: string[] = [];
    for (const file of selectArtifacts(files)) {
        const target = path.join(dir, file.name);
        if (!target.startsWith(dir + path.sep)) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, file.content);
        written.push(file.name);
    }
    return { dir, written };
}
function cleanup(dir: string) {
    try {
        fs.rmSync(dir, { recursive: true, force: true });
    } catch {
        /* best effort */
    }
}

/** Minimal environment: tools never see platform secrets (JWT_SECRET, API keys, DB URLs...). */
export const PLUGIN_CACHE_DIR = path.join(os.tmpdir(), 'orbitron-tf-plugin-cache');

export function isolatedEnv(dir: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    // Public provider binaries are cached across runs so `init` is fast after the first download.
    fs.mkdirSync(PLUGIN_CACHE_DIR, { recursive: true });
    return {
        PATH: process.env.PATH,
        HOME: dir,
        TF_PLUGIN_CACHE_DIR: PLUGIN_CACHE_DIR,
        TF_IN_AUTOMATION: '1',
        TF_INPUT: '0',
        CHECKPOINT_DISABLE: '1',
        ...extra,
    };
}

export async function run(bin: string, args: string[], cwd: string, timeoutMs = DEFAULT_TIMEOUT_MS, extraEnv: Record<string, string> = {}) {
    try {
        const { stdout, stderr } = await execFileAsync(bin, args, {
            cwd,
            env: isolatedEnv(cwd, extraEnv),
            timeout: timeoutMs,
            maxBuffer: 8 * 1024 * 1024,
        });
        return { code: 0, stdout, stderr };
    } catch (err: any) {
        // checkov/hadolint exit non-zero when findings exist; stdout still holds the report
        return {
            code: typeof err.code === 'number' ? err.code : 1,
            stdout: String(err.stdout ?? ''),
            stderr: String(err.stderr ?? err.message ?? ''),
            timedOut: Boolean(err.killed),
        };
    }
}

/**
 * Scans run in an ephemeral job on the runner (no network except `validate`, read-only root, no capabilities,
 * memory/cpu/pid limits, non-root, no platform secrets) whenever RUNNER_URL is configured. SCAN_MODE=local forces
 * the old in-process behaviour (development on a machine with the tools installed).
 */
export function remoteScanner(): RemoteRunnerRuntime | null {
    if (process.env.SCAN_MODE === 'local') return null;
    const rt = getContainerRuntime();
    return rt instanceof RemoteRunnerRuntime ? rt : null;
}

const unavailable = (tool: string, o: ScanOutcome): ExternalToolResult => ({
    tool,
    executed: false,
    ok: null,
    summary: `scanner job unavailable: ${(o.stderr.split('\n').find(Boolean) ?? 'unknown error').slice(0, 160)}`,
});
const timedOut = (tool: string): ExternalToolResult => ({ tool, executed: true, ok: null, summary: 'scanner job timed out' });

function parseValidate(toolName: string, code: number, stdout: string): ExternalToolResult {
    let parsed: any = {};
    try {
        parsed = JSON.parse(stdout || '{}');
    } catch {
        /* fall through */
    }
    const errors = Number(parsed.error_count ?? (code === 0 ? 0 : 1));
    const warnings = Number(parsed.warning_count ?? 0);
    return {
        tool: `${toolName} validate`,
        executed: true,
        ok: errors === 0,
        summary: errors === 0 ? `valid (${warnings} warnings)` : `${errors} error(s), ${warnings} warning(s)`,
        details: { diagnostics: (parsed.diagnostics ?? []).slice(0, 10) },
    };
}

function parseCheckov(code: number, stdout: string, stderr: string): ExternalToolResult {
    let parsed: any = null;
    try {
        parsed = JSON.parse(stdout);
    } catch {
        /* fall through */
    }
    const reports = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
    if (reports.length === 0 && code !== 0) {
        return { tool: 'checkov', executed: true, ok: null, summary: `checkov failed to produce a report: ${stderr.slice(0, 160)}` };
    }
    const passed = reports.reduce((n: number, r: any) => n + Number(r?.summary?.passed ?? 0), 0);
    const failed = reports.reduce((n: number, r: any) => n + Number(r?.summary?.failed ?? 0), 0);
    const failedChecks = reports
        .flatMap((r: any) => r?.results?.failed_checks ?? [])
        .slice(0, 15)
        .map((c: any) => ({ id: c.check_id, name: c.check_name, file: c.file_path }));
    return { tool: 'checkov', executed: true, ok: failed === 0, summary: `${passed} passed, ${failed} failed`, details: { passed, failed, failedChecks } };
}

function parseHadolint(findings: unknown[]): ExternalToolResult {
    return {
        tool: 'hadolint',
        executed: true,
        ok: findings.length === 0,
        summary: `${findings.length} finding(s)`,
        details: { findings: findings.slice(0, 15) },
    };
}

const TRIVY_SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'] as const;

/**
 * Trivy on the image a release just built (the runner streams `docker save` into an offline scanner job). `o` is
 * undefined when the runner did not scan at all (it predates image scanning). Only a parsed report counts as REAL.
 */
export function parseTrivyImage(o: ScanOutcome | undefined): ExternalToolResult {
    const tool = 'trivy image';
    if (!o) return { tool, executed: false, ok: null, summary: 'the runner did not scan the image (update the runner and scanner images)' };
    if (!o.available) return unavailable(tool, o);
    if (o.timedOut) return timedOut(tool);
    const why = (o.stderr.split('\n').find(Boolean) ?? 'unknown error').slice(0, 160);
    if (o.code === 64)
        return { tool, executed: false, ok: null, summary: 'the scanner image has no Trivy - rebuild it: docker compose --profile live build scanner' };
    if (o.code === 71 || o.code === 72) return { tool, executed: false, ok: null, summary: `image not scanned: ${why}` };
    let parsed: any = null;
    try {
        parsed = JSON.parse(o.stdout);
    } catch {
        /* fall through */
    }
    if (o.code !== 0 || !parsed?.counts) return { tool, executed: true, ok: null, summary: `trivy failed to produce a report: ${why}` };
    const counts = Object.fromEntries(TRIVY_SEVERITIES.map((s) => [s, Number(parsed.counts[s] ?? 0)])) as Record<(typeof TRIVY_SEVERITIES)[number], number>;
    const total = TRIVY_SEVERITIES.reduce((n, s) => n + counts[s], 0);
    const db = typeof parsed.dbUpdatedAt === 'string' ? parsed.dbUpdatedAt.slice(0, 10) : null;
    const listed = TRIVY_SEVERITIES.filter((s) => counts[s] > 0).map((s) => `${counts[s]} ${s}`);
    return {
        tool,
        executed: true,
        ok: counts.CRITICAL + counts.HIGH === 0,
        summary: `${total === 0 ? 'no known vulnerabilities' : listed.join(', ')}${db ? ` (vulnerability DB of ${db})` : ''}`,
        details: {
            counts,
            total,
            top: Array.isArray(parsed.top) ? parsed.top.slice(0, 15) : [],
            dbUpdatedAt: parsed.dbUpdatedAt ?? null,
            os: parsed.os ?? null,
        },
    };
}

export async function runIacValidate(files: ArtifactFile[], binaries = ['tofu', 'terraform']): Promise<ExternalToolResult> {
    const remote = remoteScanner();
    if (remote) {
        const tfFiles = selectArtifacts(files.filter((f) => /\.tf$/i.test(f?.name ?? '')));
        if (tfFiles.length === 0) return { tool: 'tofu validate', executed: false, ok: null, summary: 'No .tf files supplied to validate' };
        const o = await remote.scan('validate', tfFiles);
        if (!o.available) return unavailable('tofu validate', o);
        if (o.timedOut) return timedOut('tofu validate');
        if (o.code === 10) return { tool: 'tofu', executed: true, ok: false, summary: `init failed: ${o.stderr.split('\n').find(Boolean) ?? 'unknown error'}` };
        return parseValidate('tofu', o.code, o.stdout);
    }
    const bin = findBinary(binaries);
    if (!bin) {
        return { tool: 'tofu/terraform validate', executed: false, ok: null, summary: 'OpenTofu/Terraform not installed on the API host' };
    }
    const tfFiles = files.filter((f) => /\.tf$/i.test(f?.name ?? ''));
    if (tfFiles.length === 0) {
        return { tool: path.basename(bin), executed: false, ok: null, summary: 'No .tf files supplied to validate' };
    }
    const { dir } = writeArtifacts(tfFiles);
    try {
        const init = await run(bin, ['init', '-backend=false', '-input=false', '-no-color'], dir);
        if (init.code !== 0) {
            return {
                tool: path.basename(bin),
                executed: true,
                ok: false,
                summary: `init failed: ${init.stderr.split('\n').find(Boolean) ?? 'unknown error'}`,
            };
        }
        const validate = await run(bin, ['validate', '-json', '-no-color'], dir);
        return parseValidate(path.basename(bin), validate.code, validate.stdout);
    } finally {
        cleanup(dir);
    }
}

export async function runCheckov(files: ArtifactFile[]): Promise<ExternalToolResult> {
    const remote = remoteScanner();
    if (remote) {
        const selected = selectArtifacts(files);
        if (selected.length === 0) return { tool: 'checkov', executed: false, ok: null, summary: 'No scannable files supplied' };
        const o = await remote.scan('checkov', selected);
        if (!o.available) return unavailable('checkov', o);
        if (o.timedOut) return timedOut('checkov');
        return parseCheckov(o.code, o.stdout, o.stderr);
    }
    const bin = findBinary(['checkov']);
    if (!bin) {
        return { tool: 'checkov', executed: false, ok: null, summary: 'Checkov not installed on the API host' };
    }
    const { dir, written } = writeArtifacts(files);
    if (written.length === 0) {
        cleanup(dir);
        return { tool: 'checkov', executed: false, ok: null, summary: 'No scannable files supplied' };
    }
    try {
        const res = await run(bin, ['-d', dir, '--quiet', '--compact', '-o', 'json'], dir);
        return parseCheckov(res.code, res.stdout, res.stderr);
    } finally {
        cleanup(dir);
    }
}

export async function runHadolint(files: ArtifactFile[]): Promise<ExternalToolResult> {
    const remote = remoteScanner();
    if (remote) {
        const dockerfiles = selectArtifacts(files.filter((f) => /(^|\/)Dockerfile[^/]*$/i.test(f?.name ?? '')));
        if (dockerfiles.length === 0) return { tool: 'hadolint', executed: false, ok: null, summary: 'No Dockerfile supplied' };
        const o = await remote.scan('hadolint', dockerfiles);
        if (!o.available) return unavailable('hadolint', o);
        if (o.timedOut) return timedOut('hadolint');
        try {
            return parseHadolint(JSON.parse(o.stdout || '[]'));
        } catch {
            return { tool: 'hadolint', executed: true, ok: null, summary: `hadolint produced no parsable report: ${o.stderr.slice(0, 120)}` };
        }
    }
    const bin = findBinary(['hadolint']);
    if (!bin) {
        return { tool: 'hadolint', executed: false, ok: null, summary: 'Hadolint not installed on the API host' };
    }
    const dockerfiles = files.filter((f) => /(^|\/)Dockerfile[^/]*$/i.test(f?.name ?? ''));
    if (dockerfiles.length === 0) {
        return { tool: 'hadolint', executed: false, ok: null, summary: 'No Dockerfile supplied' };
    }
    const { dir, written } = writeArtifacts(dockerfiles);
    try {
        const findings: unknown[] = [];
        for (const rel of written) {
            const res = await run(bin, ['--format', 'json', rel], dir, 30_000);
            try {
                findings.push(...JSON.parse(res.stdout || '[]'));
            } catch {
                /* ignore unparsable output */
            }
        }
        return parseHadolint(findings);
    } finally {
        cleanup(dir);
    }
}

export function formatExternalResults(results: ExternalToolResult[]): string {
    const ran = results.filter((r) => r.executed);
    const skipped = results.filter((r) => !r.executed);
    const parts: string[] = [];
    if (ran.length) parts.push(`REAL: ${ran.map((r) => `${r.tool} → ${r.summary}`).join('; ')}`);
    if (skipped.length) parts.push(`NOT RUN: ${skipped.map((r) => `${r.tool} (${r.summary})`).join('; ')}`);
    return parts.join(' | ');
}
