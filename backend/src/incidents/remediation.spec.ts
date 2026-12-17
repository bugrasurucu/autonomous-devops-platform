import { chooseAction, containerNameFor, MAX_CPUS, MAX_MEMORY_MB, parseDeployTag, remediateContainer, ExecFn } from './remediation';

describe('remediation helpers', () => {
    it('chooses the action from incident keywords', () => {
        expect(chooseAction('High CPU utilization')).toBe('raise_cpu');
        expect(chooseAction('Memory leak in worker')).toBe('raise_memory');
        expect(chooseAction('502 error rate spike')).toBe('restart');
    });

    it('parses only well-formed deploy tags', () => {
        expect(parseDeployTag('boom [deploy:DEP-1797513]')).toBe('DEP-1797513');
        expect(parseDeployTag('[deploy:../etc]')).toBeNull();
        expect(parseDeployTag('[deploy:]')).toBeNull();
        expect(parseDeployTag(null)).toBeNull();
    });

    it('derives a sanitized container name and rejects empty ids', () => {
        expect(containerNameFor('DEP-123_a')).toBe('orbitron-live-dep123a');
        expect(containerNameFor('../x; rm -rf /')).toBe('orbitron-live-xrmrf');
        expect(() => containerNameFor('---')).toThrow();
    });
});

describe('remediateContainer (fake docker)', () => {
    const fakeDocker = (state: { running: boolean; mem: number; nano: number }, opts: { failOn?: string } = {}) => {
        const calls: string[][] = [];
        const exec: ExecFn = async (_f, args) => {
            calls.push(args);
            if (opts.failOn && args[0] === opts.failOn) throw new Error(`${args[0]} blew up\nstack`);
            if (args[0] === 'inspect') return { stdout: `${state.running}|${state.mem}|${state.nano}\n`, stderr: '' };
            if (args[0] === 'update') {
                const mem = args.find((a) => a.startsWith('--memory='));
                const cpu = args.find((a) => a.startsWith('--cpus='));
                if (mem) state.mem = parseInt(mem.split('=')[1]) * 1048576;
                if (cpu) state.nano = parseFloat(cpu.split('=')[1]) * 1e9;
            }
            return { stdout: '', stderr: '' };
        };
        return { exec, calls };
    };

    it('doubles memory, verifies the container is running, and passes argv (no shell)', async () => {
        const { exec, calls } = fakeDocker({ running: true, mem: 256 * 1048576, nano: 0 });
        const r = await remediateContainer('DEP-1', 'raise_memory', exec);
        expect(r).toMatchObject({ executed: true, ok: true, action: 'raise_memory', container: 'orbitron-live-dep1' });
        expect(r.summary).toContain('256 → 512 MB');
        expect(calls.find((c) => c[0] === 'update')).toEqual(['update', '--memory=512m', '--memory-swap=512m', 'orbitron-live-dep1']);
    });

    it('never exceeds the memory and cpu ceilings', async () => {
        const mem = fakeDocker({ running: true, mem: MAX_MEMORY_MB * 1048576, nano: 0 });
        expect(await remediateContainer('d', 'raise_memory', mem.exec)).toMatchObject({ executed: false });
        expect(mem.calls.some((c) => c[0] === 'update')).toBe(false);

        const cpu = fakeDocker({ running: true, mem: 0, nano: MAX_CPUS * 1e9 });
        expect(await remediateContainer('d', 'raise_cpu', cpu.exec)).toMatchObject({ executed: false });

        const clamp = fakeDocker({ running: true, mem: 1500 * 1048576, nano: 0 });
        await remediateContainer('d', 'raise_memory', clamp.exec);
        expect(clamp.calls.find((c) => c[0] === 'update')![1]).toBe(`--memory=${MAX_MEMORY_MB}m`);
    });

    it('does not run anything when the container does not exist', async () => {
        const calls: string[][] = [];
        const exec: ExecFn = async (_f, a) => { calls.push(a); throw new Error('No such object'); };
        const r = await remediateContainer('DEP-404', 'restart', exec);
        expect(r.executed).toBe(false);
        expect(calls).toEqual([expect.arrayContaining(['inspect'])]);
    });

    it('reports failure honestly when docker errors or the container is down afterwards', async () => {
        const failed = fakeDocker({ running: true, mem: 0, nano: 0 }, { failOn: 'restart' });
        expect(await remediateContainer('d', 'restart', failed.exec)).toMatchObject({ executed: true, ok: false });

        const state = { running: true, mem: 0, nano: 0 };
        const { exec } = fakeDocker(state);
        const wrapped: ExecFn = async (f, a) => { const r = await exec(f, a); if (a[0] === 'restart') state.running = false; return r; };
        const down = await remediateContainer('d', 'restart', wrapped);
        expect(down).toMatchObject({ executed: true, ok: false });
        expect(down.summary).toContain('not running');
    });
});
