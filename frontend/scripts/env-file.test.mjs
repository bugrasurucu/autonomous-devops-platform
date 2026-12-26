import assert from 'node:assert/strict';
import test from 'node:test';
import { parseEnvFile } from '../src/lib/env-file.ts';

test('reads the lines of a .env file the way dotenv does', () => {
    const { variables, skipped } = parseEnvFile(
        [
            '# database',
            '',
            'DATABASE_URL=postgres://app:p#w@db/app?a=b',
            '  export API_KEY = abc123  # from the console',
            'QUOTED="two words # kept"',
            "SINGLE='a \"b\" c' # note",
            'EMPTY=',
            'WINDOWS=yes\r',
        ].join('\n'),
    );
    assert.deepEqual(variables, [
        { name: 'DATABASE_URL', value: 'postgres://app:p#w@db/app?a=b' },
        { name: 'API_KEY', value: 'abc123' },
        { name: 'QUOTED', value: 'two words # kept' },
        { name: 'SINGLE', value: 'a "b" c' },
        { name: 'EMPTY', value: '' },
        { name: 'WINDOWS', value: 'yes' },
    ]);
    assert.deepEqual(skipped, []);
});

test('the last line of a repeated name counts, and lines that hold no variable are given by number, not by content', () => {
    const { variables, skipped } = parseEnvFile('A=1\nsecret without a name\nA=2\n9B=x\nKEY="open\nmore"');
    assert.deepEqual(variables, [{ name: 'A', value: '2' }]);
    assert.deepEqual(skipped, [2, 4, 5, 6]);
});
