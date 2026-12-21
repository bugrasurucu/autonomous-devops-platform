import { ExternalToolResult, runCheckov, runHadolint, runIacValidate } from '../tools/scanners';
import { Bundle, infraFilesForJobs } from './bundle';
import type { Check, Finding, StageStatus } from './types';

/** Turns a scanner result into a Check with structured findings. */
export function toCheck(id: string, r: ExternalToolResult, blocking: boolean, durationMs?: number): Check {
    const d: any = r.details ?? {};
    let findings: Finding[] | undefined;
    if (id === 'checkov' && Array.isArray(d.failedChecks)) {
        findings = d.failedChecks.map((c: any) => ({ id: c.id, level: 'warning' as const, message: c.name, file: c.file }));
    } else if (id === 'hadolint' && Array.isArray(d.findings)) {
        findings = d.findings.map((f: any) => ({
            id: f.code,
            level: f.level === 'error' ? ('error' as const) : f.level === 'warning' ? ('warning' as const) : ('info' as const),
            message: f.message,
            file: `${f.file ?? 'Dockerfile'}:${f.line ?? '?'}`,
        }));
    } else if (id === 'trivy' && Array.isArray(d.top)) {
        findings = d.top.map((v: any) => ({
            id: v.id,
            level: v.severity === 'CRITICAL' || v.severity === 'HIGH' ? ('error' as const) : v.severity === 'MEDIUM' ? ('warning' as const) : ('info' as const),
            message: `${v.severity} ${v.package} ${v.installed}${v.fixed ? ` (fixed in ${v.fixed})` : ' (no fix yet)'}`,
            file: v.target,
        }));
    } else if (id === 'validate' && Array.isArray(d.diagnostics)) {
        findings = d.diagnostics.map((x: any) => ({
            id: x.summary ?? 'diagnostic',
            level: x.severity === 'error' ? ('error' as const) : ('warning' as const),
            message: [x.summary, x.detail].filter(Boolean).join(': '),
            file: x.range?.filename ? `${x.range.filename}:${x.range.start?.line ?? '?'}` : undefined,
        }));
    }
    return { id, tool: r.tool, executed: r.executed, ok: r.ok, blocking, summary: r.summary, findings, durationMs };
}

/** Hadolint info/style findings do not fail a build; only error-level ones do. */
export function hadolintBlocks(check: Check): boolean {
    return Boolean(check.executed && check.findings?.some((f) => f.level === 'error'));
}

async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
    const t = Date.now();
    const r = await fn();
    return [r, Date.now() - t];
}

/**
 * Runs the real tools on a bundle: `tofu validate` on the infrastructure, Checkov on everything, Hadolint on the
 * Dockerfile. Validate errors and Hadolint errors block; Checkov findings are reported for the approver.
 */
export async function verifyBundle(bundle: Bundle): Promise<Check[]> {
    const files = bundle.files.map((f) => ({ name: f.path, content: f.content }));
    const tf = infraFilesForJobs(bundle);
    const jobs: Array<Promise<Check>> = [];
    if (tf.length) jobs.push(timed(() => runIacValidate(tf)).then(([r, ms]) => toCheck('validate', r, true, ms)));
    jobs.push(timed(() => runCheckov(files)).then(([r, ms]) => toCheck('checkov', r, false, ms)));
    if (files.some((f) => f.name === 'Dockerfile')) {
        jobs.push(
            timed(() => runHadolint(files.filter((f) => f.name === 'Dockerfile'))).then(([r, ms]) => {
                const c = toCheck('hadolint', r, true, ms);
                // only error-level findings decide the verdict
                if (c.executed) c.ok = !hadolintBlocks(c);
                return c;
            }),
        );
    }
    return Promise.all(jobs);
}

/** Stage verdict from its checks: a blocking failure fails it, any other failure or a check that did not run warns. */
export function verdict(checks: Check[]): StageStatus {
    if (checks.some((c) => c.blocking && c.executed && c.ok === false)) return 'failed';
    if (checks.some((c) => c.ok === false || !c.executed || c.ok === null)) return 'warning';
    return 'passed';
}

export function describeChecks(checks: Check[]): string {
    return checks.map((c) => `${c.tool}: ${c.executed ? c.summary : `not run (${c.summary})`}`).join('; ');
}
