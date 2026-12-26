'use strict';
/** scanner/kube.sh with a fake kubectl: what the job lets out when the cluster refuses something. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'scanner', 'kube.sh');
const VALUE = Buffer.from('postgres://app:p4ssw0rd@db/app').toString('base64');
// what kubectl prints when the API server refuses the patch of an object that exists
const REFUSED = `error when applying patch:
{"data":{"DATABASE_URL":"${VALUE}"}}
to:
Resource: "/v1, Resource=secrets", GroupVersionKind: "/v1, Kind=Secret"
Object: &{map["data":map["DATABASE_URL":"${VALUE}"]]}
for: "STDIN": error when patching "STDIN": admission webhook denied the request`;

const kube = (args, input) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kube-test-'));
    try {
        fs.writeFileSync(path.join(dir, 'kubectl'), `#!/bin/sh\ncase "$*" in *" apply "*) cat <<'OUT' >&2\n${REFUSED}\nOUT\nexit 1;; esac\n`, { mode: 0o755 });
        return spawnSync('sh', [SCRIPT, ...args], { input, encoding: 'utf8', env: { PATH: `${dir}:${process.env.PATH}` } });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
};

for (const [name, args, code] of [
    ['a release', ['apply', 'orbitron-x', 'web', '5'], 10],
    ['a restart with new variables', ['run', 'orbitron-x', 'web', '{}', '5'], 12],
]) {
    test(`${name} the cluster refuses says why without the objects kubectl repeats`, () => {
        const r = kube(args, '{}');
        assert.equal(r.status, code);
        assert.match(r.stderr, /admission webhook denied the request/);
        assert.ok(!(r.stdout + r.stderr).includes(VALUE));
    });
}
