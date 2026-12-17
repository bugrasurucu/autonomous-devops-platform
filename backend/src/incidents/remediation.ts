import { execFile as nodeExecFile } from 'child_process';
import { promisify } from 'util';

/**
 * REAL remediation for containers Orbitron itself runs (`orbitron-live-*`, free, local Docker).
 *
 * Boundaries:
 *  - only an allow-list of actions: restart | raise_memory | raise_cpu
 *  - only containers named orbitron-live-<id>; the id is sanitized, never used in a shell
 *  - hard ceilings (memory <= 2048 MB, cpus <= 4) so an incident cannot make an unbounded change
 *  - success is VERIFIED (container running after the action), not assumed
 */

export type RemediationAction = 'restart' | 'raise_memory' | 'raise_cpu';

export interface RemediationResult {
    executed: boolean;
    ok: boolean | null;
    action: RemediationAction | null;
    container: string | null;
    summary: string;
}

export const MAX_MEMORY_MB = 2048;
export const MAX_CPUS = 4;

export type ExecFn = (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
const defaultExec: ExecFn = promisify(nodeExecFile) as unknown as ExecFn;

/** Picks the action from the same keywords the runbook matcher uses. */
export function chooseAction(title: string): RemediationAction {
    const t = (title || '').toLowerCase();
    if (t.includes('cpu')) return 'raise_cpu';
    if (t.includes('memory') || t.includes('leak')) return 'raise_memory';
    return 'restart';
}

/** Incidents that target a deployment carry a `[deploy:DEP-123]` tag in their description. */
export function parseDeployTag(description?: string | null): string | null {
    const m = /\[deploy:([A-Za-z0-9_-]{1,64})\]/.exec(description ?? '');
    return m ? m[1] : null;
}

export function containerNameFor(deployId: string): string {
    const clean = String(deployId ?? '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    if (!clean) throw new Error('A valid deployment id is required');
    return `orbitron-live-${clean}`;
}

const skipped = (summary: string, action: RemediationAction | null = null, container: string | null = null): RemediationResult => ({
    executed: false, ok: null, action, container, summary,
});

export async function remediateContainer(
    deployId: string,
    action: RemediationAction,
    exec: ExecFn = defaultExec,
): Promise<RemediationResult> {
    let container: string;
    try {
        container = containerNameFor(deployId);
    } catch (e: any) {
        return skipped(e.message, action);
    }

    const inspect = async () => {
        try {
            const { stdout } = await exec('docker', ['inspect', '-f', '{{.State.Running}}|{{.HostConfig.Memory}}|{{.HostConfig.NanoCpus}}', container]);
            const [running, mem, nano] = stdout.trim().split('|');
            return { running: running === 'true', memBytes: Number(mem) || 0, nanoCpus: Number(nano) || 0 };
        } catch {
            return null;
        }
    };

    const before = await inspect();
    if (!before) return skipped(`Container ${container} not found (or Docker unavailable)`, action, container);

    try {
        if (action === 'restart') {
            await exec('docker', ['restart', '-t', '10', container]);
        } else if (action === 'raise_memory') {
            const currentMb = before.memBytes > 0 ? Math.round(before.memBytes / 1048576) : 512;
            const targetMb = Math.min(MAX_MEMORY_MB, currentMb * 2);
            if (targetMb <= currentMb) return skipped(`Memory already at the ${MAX_MEMORY_MB} MB ceiling — manual action required`, action, container);
            await exec('docker', ['update', `--memory=${targetMb}m`, `--memory-swap=${targetMb}m`, container]);
        } else {
            const currentCpus = before.nanoCpus > 0 ? before.nanoCpus / 1e9 : 1;
            const targetCpus = Math.min(MAX_CPUS, currentCpus * 2);
            if (targetCpus <= currentCpus) return skipped(`CPU already at the ${MAX_CPUS} cpu ceiling — manual action required`, action, container);
            await exec('docker', ['update', `--cpus=${targetCpus}`, container]);
        }
    } catch (e: any) {
        return { executed: true, ok: false, action, container, summary: `docker ${action} failed: ${String(e?.message ?? e).split('\n')[0].slice(0, 160)}` };
    }

    const after = await inspect();
    const ok = Boolean(after?.running);
    let detail = '';
    if (after && action === 'raise_memory') detail = ` (memory ${Math.round(before.memBytes / 1048576) || 'unlimited'} → ${Math.round(after.memBytes / 1048576)} MB)`;
    if (after && action === 'raise_cpu') detail = ` (cpus ${before.nanoCpus ? before.nanoCpus / 1e9 : 'unlimited'} → ${after.nanoCpus / 1e9})`;
    return {
        executed: true,
        ok,
        action,
        container,
        summary: ok ? `${action} applied to ${container}${detail}; container verified running` : `${action} ran but ${container} is not running afterwards`,
    };
}
