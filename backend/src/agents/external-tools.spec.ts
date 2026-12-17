import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { findBinary, runCheckov, runIacValidate, sanitizeArtifactPath, formatExternalResults } from './external-tools';
import { executeAgentTool } from './agent-tools.registry';

describe('external-tools', () => {
    describe('sanitizeArtifactPath', () => {
        it.each([
            ['main.tf', 'main.tf'],
            ['terraform/main.tf', 'terraform/main.tf'],
            ['a/../b.tf', 'b.tf'],
        ])('accepts %s', (input, expected) => {
            expect(sanitizeArtifactPath(input)).toBe(expected);
        });

        it.each(['../evil.tf', '/etc/passwd', '..', 'a/../../x', '', 'a\0b'])('rejects %j', (input) => {
            expect(sanitizeArtifactPath(input)).toBeNull();
        });
    });

    describe('findBinary', () => {
        let dir: string;
        beforeEach(() => {
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-bin-'));
        });
        afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

        it('finds an executable on the given PATH', () => {
            const bin = path.join(dir, 'faketool');
            fs.writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
            expect(findBinary(['faketool'], dir)).toBe(bin);
        });

        it('ignores non-executable files and missing tools', () => {
            fs.writeFileSync(path.join(dir, 'plain'), 'x', { mode: 0o644 });
            expect(findBinary(['plain'], dir)).toBeNull();
            expect(findBinary(['nope'], dir)).toBeNull();
        });
    });

    describe('when tools are not installed', () => {
        const original = process.env.PATH;
        beforeEach(() => {
            process.env.PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-empty-'));
        });
        afterEach(() => {
            process.env.PATH = original;
        });

        it('reports executed=false instead of pretending to scan', async () => {
            const validate = await runIacValidate([{ name: 'main.tf', content: 'resource "x" "y" {}' }]);
            const checkov = await runCheckov([{ name: 'main.tf', content: '' }]);
            expect(validate.executed).toBe(false);
            expect(checkov.executed).toBe(false);
            expect(formatExternalResults([validate, checkov])).toContain('NOT RUN');
        });

        it('executeAgentTool labels output as not run and flags realExecution=false', async () => {
            const res = await executeAgentTool('security.scan', {
                provider: 'aws',
                files: [{ name: 'Dockerfile', content: 'FROM node:20\n' }],
            });
            expect(res.output).toContain('NOT RUN');
            expect(res.metadata.realExecution).toBe(false);
        });
    });

    it('runs a stubbed checkov and parses its JSON report', async () => {
        const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-stub-'));
        const report = JSON.stringify({ summary: { passed: 4, failed: 1 }, results: { failed_checks: [{ check_id: 'CKV_X', check_name: 'n', file_path: '/main.tf' }] } });
        fs.writeFileSync(path.join(binDir, 'checkov'), `#!/bin/sh\necho '${report}'\nexit 1\n`, { mode: 0o755 });
        const original = process.env.PATH;
        process.env.PATH = `${binDir}${path.delimiter}${original}`;
        try {
            const res = await runCheckov([{ name: 'main.tf', content: 'resource "a" "b" {}' }]);
            expect(res.executed).toBe(true);
            expect(res.ok).toBe(false);
            expect(res.summary).toBe('4 passed, 1 failed');
        } finally {
            process.env.PATH = original;
            fs.rmSync(binDir, { recursive: true, force: true });
        }
    });

    it('runs tofu with an isolated environment (no platform secrets, shared plugin cache)', async () => {
        const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-tofu-'));
        const script = `#!/bin/sh
if [ "$1" = "validate" ]; then
  echo "{\\"error_count\\":0,\\"warning_count\\":0,\\"diagnostics\\":[{\\"summary\\":\\"jwt=$JWT_SECRET cache=$TF_PLUGIN_CACHE_DIR\\"}]}"
fi
exit 0
`;
        fs.writeFileSync(path.join(binDir, 'tofu'), script, { mode: 0o755 });
        const original = process.env.PATH;
        process.env.PATH = `${binDir}${path.delimiter}${original}`;
        process.env.JWT_SECRET = 'super-secret-should-not-leak-0123456789';
        try {
            const res = await runIacValidate([{ name: 'main.tf', content: '# empty' }]);
            expect(res.executed).toBe(true);
            expect(res.ok).toBe(true);
            expect(res.summary).toContain('valid');
            // the stub echoes env it saw; secret must be absent, cache dir present
            const raw = (res as any).details;
            expect(JSON.stringify(raw)).toContain('jwt= cache=');
            expect(JSON.stringify(raw)).not.toContain('super-secret');
            expect(JSON.stringify(raw)).toContain('orbitron-tf-plugin-cache');
        } finally {
            process.env.PATH = original;
            delete process.env.JWT_SECRET;
            fs.rmSync(binDir, { recursive: true, force: true });
        }
    });
});
