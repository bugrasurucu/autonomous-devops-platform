import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { findBinary, runCheckov, runIacValidate, sanitizeArtifactPath, formatExternalResults, parseTrivyImage } from './scanners';
import { toCheck } from '../pipeline/checks';

describe('scanners', () => {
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
    });

    it('runs a stubbed checkov and parses its JSON report', async () => {
        const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-stub-'));
        const report = JSON.stringify({
            summary: { passed: 4, failed: 1 },
            results: { failed_checks: [{ check_id: 'CKV_X', check_name: 'n', file_path: '/main.tf' }] },
        });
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

    describe('parseTrivyImage', () => {
        const ok = (stdout: string, code = 0) => ({ available: true, code, stdout, stderr: '' });
        const report = {
            counts: { CRITICAL: 1, HIGH: 2, MEDIUM: 0, LOW: 4, UNKNOWN: 0 },
            total: 7,
            dbUpdatedAt: '2026-12-20T06:12:00Z',
            os: 'debian 12.8',
            top: [
                { id: 'CVE-2026-0001', severity: 'CRITICAL', package: 'openssl', installed: '3.0.1', fixed: '3.0.15', target: 'app (debian 12.8)' },
                { id: 'CVE-2026-0002', severity: 'LOW', package: 'zlib', installed: '1.2', fixed: '', target: 'app (debian 12.8)' },
            ],
        };

        it('is REAL only when a report came back, counted by severity with the DB date', () => {
            const r = parseTrivyImage(ok(JSON.stringify(report)));
            expect(r).toMatchObject({ tool: 'trivy image', executed: true, ok: false });
            expect(r.summary).toBe('1 CRITICAL, 2 HIGH, 4 LOW (vulnerability DB of 2026-12-20)');
            expect(formatExternalResults([r])).toMatch(/^REAL: trivy image → 1 CRITICAL/);
        });

        it('passes an image with no known vulnerabilities', () => {
            const r = parseTrivyImage(ok(JSON.stringify({ counts: {}, total: 0, top: [] })));
            expect(r).toMatchObject({ executed: true, ok: true, summary: 'no known vulnerabilities' });
        });

        it('is NOT RUN when there was no scan, no scanner, no Trivy in it, or the image never reached it', () => {
            const cases = [
                parseTrivyImage(undefined),
                parseTrivyImage({ available: false, code: 1, stdout: '', stderr: 'scanner image orbitron-scanner:latest not found' }),
                parseTrivyImage({ available: true, code: 64, stdout: '', stderr: 'unknown tool' }),
                parseTrivyImage({ available: true, code: 71, stdout: '', stderr: 'image does not fit in the scan workdir' }),
                parseTrivyImage({ available: true, code: 72, stdout: '', stderr: 'no image received' }),
            ];
            for (const r of cases) expect(r).toMatchObject({ executed: false, ok: null });
            expect(cases[3].summary).toBe('image not scanned: image does not fit in the scan workdir');
            expect(formatExternalResults(cases)).toMatch(/^NOT RUN: trivy image/);
        });

        it('never invents a verdict when Trivy ran but produced no report', () => {
            const r = parseTrivyImage({ available: true, code: 73, stdout: '', stderr: 'FATAL: unable to open DB' });
            expect(r).toMatchObject({ executed: true, ok: null, summary: 'trivy failed to produce a report: FATAL: unable to open DB' });
            expect(parseTrivyImage(ok('not json'))).toMatchObject({ executed: true, ok: null });
        });

        it('becomes a non-blocking check whose findings carry the severity', () => {
            const c = toCheck('trivy', parseTrivyImage(ok(JSON.stringify(report))), false, 1200);
            expect(c).toMatchObject({ id: 'trivy', blocking: false, durationMs: 1200 });
            expect(c.findings).toEqual([
                { id: 'CVE-2026-0001', level: 'error', message: 'CRITICAL openssl 3.0.1 (fixed in 3.0.15)', file: 'app (debian 12.8)' },
                { id: 'CVE-2026-0002', level: 'info', message: 'LOW zlib 1.2 (no fix yet)', file: 'app (debian 12.8)' },
            ]);
        });
    });
});
