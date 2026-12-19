import { ContainerRuntime } from '../runtime/container-runtime';
import { containerNameFor, MAX_CPUS, MAX_MEMORY_MB, remediateContainer } from './remediation';

describe('remediation helpers', () => {
    it('derives a sanitized container name and rejects empty ids', () => {
        expect(containerNameFor('DEP-123_a')).toBe('orbitron-live-dep123a');
        expect(containerNameFor('../x; rm -rf /')).toBe('orbitron-live-xrmrf');
        expect(() => containerNameFor('---')).toThrow();
    });
});

describe('remediateContainer (fake runtime)', () => {
    const fakeRuntime = (
        state: { running: boolean; mem: number; nano: number; exists?: boolean },
        opts: { failOn?: string; downAfterRestart?: boolean } = {},
    ) => {
        const calls: Array<[string, ...unknown[]]> = [];
        const rt: ContainerRuntime = {
            kind: 'runner',
            capabilities: async () => ({ release: true, kubernetes: false, provision: false, images: null }),
            release: async () => {
                throw new Error('not used');
            },
            run: async () => undefined,
            probe: async () => ({ reachable: true, status: 200, ms: 1 }),
            remove: async () => undefined,
            logs: async () => [],
            inspect: async (name) => {
                calls.push(['inspect', name]);
                if (state.exists === false) return null;
                return {
                    id: 'abc',
                    running: state.running,
                    startedAt: '',
                    status: state.running ? 'running' : 'exited',
                    memBytes: state.mem,
                    nanoCpus: state.nano,
                    image: 'img',
                    restartCount: 0,
                    exitCode: state.running ? 0 : 137,
                    oomKilled: !state.running,
                };
            },
            restart: async (name) => {
                calls.push(['restart', name]);
                if (opts.failOn === 'restart') throw new Error('restart blew up\nstack');
                state.running = !opts.downAfterRestart;
            },
            update: async (name, l) => {
                calls.push(['update', name, l]);
                if (l.memoryMb !== undefined) state.mem = l.memoryMb * 1048576;
                if (l.cpus !== undefined) state.nano = l.cpus * 1e9;
            },
        };
        return { rt, calls };
    };

    it('doubles memory and verifies the container is running afterwards', async () => {
        const { rt, calls } = fakeRuntime({ running: true, mem: 256 * 1048576, nano: 0 });
        const r = await remediateContainer('DEP-1', 'raise_memory', rt);
        expect(r).toMatchObject({ executed: true, ok: true, action: 'raise_memory', container: 'orbitron-live-dep1' });
        expect(r.summary).toContain('256 → 512 MB');
        expect(calls.find((c) => c[0] === 'update')).toEqual(['update', 'orbitron-live-dep1', { memoryMb: 512 }]);
    });

    it('starts an out-of-memory killed container again after raising its limit', async () => {
        const { rt, calls } = fakeRuntime({ running: false, mem: 512 * 1048576, nano: 0 });
        const r = await remediateContainer('DEP-2', 'raise_memory', rt);
        expect(r).toMatchObject({ executed: true, ok: true });
        expect(calls.map((c) => c[0])).toEqual(['inspect', 'update', 'restart', 'inspect']);
    });

    it('never exceeds the memory and cpu ceilings', async () => {
        const mem = fakeRuntime({ running: true, mem: MAX_MEMORY_MB * 1048576, nano: 0 });
        expect(await remediateContainer('d', 'raise_memory', mem.rt)).toMatchObject({ executed: false });
        expect(mem.calls.some((c) => c[0] === 'update')).toBe(false);

        const cpu = fakeRuntime({ running: true, mem: 0, nano: MAX_CPUS * 1e9 });
        expect(await remediateContainer('d', 'raise_cpu', cpu.rt)).toMatchObject({ executed: false });

        const clamp = fakeRuntime({ running: true, mem: 1500 * 1048576, nano: 0 });
        await remediateContainer('d', 'raise_memory', clamp.rt);
        expect(clamp.calls.find((c) => c[0] === 'update')[2]).toEqual({ memoryMb: MAX_MEMORY_MB });
    });

    it('does nothing when the container does not exist', async () => {
        const { rt, calls } = fakeRuntime({ running: false, mem: 0, nano: 0, exists: false });
        const r = await remediateContainer('DEP-404', 'restart', rt);
        expect(r.executed).toBe(false);
        expect(calls.map((c) => c[0])).toEqual(['inspect']);
    });

    it('reports failure honestly when the runtime errors or the container is down afterwards', async () => {
        const failed = fakeRuntime({ running: true, mem: 0, nano: 0 }, { failOn: 'restart' });
        const f = await remediateContainer('d', 'restart', failed.rt);
        expect(f).toMatchObject({ executed: true, ok: false });
        expect(f.summary).not.toContain('stack');

        const down = await remediateContainer('d', 'restart', fakeRuntime({ running: true, mem: 0, nano: 0 }, { downAfterRestart: true }).rt);
        expect(down).toMatchObject({ executed: true, ok: false });
        expect(down.summary).toContain('not running');
    });
});
