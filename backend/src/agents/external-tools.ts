import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';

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

function writeArtifacts(files: ArtifactFile[]): { dir: string; written: string[] } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitron-tool-'));
    const written: string[] = [];
    for (const file of files.slice(0, MAX_FILES)) {
        const rel = sanitizeArtifactPath(file?.name);
        if (!rel || typeof file.content !== 'string' || Buffer.byteLength(file.content) > MAX_FILE_BYTES) continue;
        const target = path.join(dir, rel);
        if (!target.startsWith(dir + path.sep)) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, file.content);
        written.push(rel);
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

export async function run(
    bin: string,
    args: string[],
    cwd: string,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    extraEnv: Record<string, string> = {},
) {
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

export async function runIacValidate(files: ArtifactFile[], binaries = ['tofu', 'terraform']): Promise<ExternalToolResult> {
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
        let parsed: any = {};
        try {
            parsed = JSON.parse(validate.stdout || '{}');
        } catch {
            /* fall through */
        }
        const errors = Number(parsed.error_count ?? (validate.code === 0 ? 0 : 1));
        const warnings = Number(parsed.warning_count ?? 0);
        return {
            tool: `${path.basename(bin)} validate`,
            executed: true,
            ok: errors === 0,
            summary: errors === 0 ? `valid (${warnings} warnings)` : `${errors} error(s), ${warnings} warning(s)`,
            details: { diagnostics: (parsed.diagnostics ?? []).slice(0, 10) },
        };
    } finally {
        cleanup(dir);
    }
}

export async function runCheckov(files: ArtifactFile[]): Promise<ExternalToolResult> {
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
        let parsed: any = null;
        try {
            parsed = JSON.parse(res.stdout);
        } catch {
            /* fall through */
        }
        const reports = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
        if (reports.length === 0 && res.code !== 0) {
            return { tool: 'checkov', executed: true, ok: null, summary: `checkov failed to produce a report: ${res.stderr.slice(0, 160)}` };
        }
        const passed = reports.reduce((n: number, r: any) => n + Number(r?.summary?.passed ?? 0), 0);
        const failed = reports.reduce((n: number, r: any) => n + Number(r?.summary?.failed ?? 0), 0);
        const failedChecks = reports
            .flatMap((r: any) => r?.results?.failed_checks ?? [])
            .slice(0, 15)
            .map((c: any) => ({ id: c.check_id, name: c.check_name, file: c.file_path }));
        return {
            tool: 'checkov',
            executed: true,
            ok: failed === 0,
            summary: `${passed} passed, ${failed} failed`,
            details: { passed, failed, failedChecks },
        };
    } finally {
        cleanup(dir);
    }
}

export async function runHadolint(files: ArtifactFile[]): Promise<ExternalToolResult> {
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
        return {
            tool: 'hadolint',
            executed: true,
            ok: findings.length === 0,
            summary: `${findings.length} finding(s)`,
            details: { findings: findings.slice(0, 15) },
        };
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
