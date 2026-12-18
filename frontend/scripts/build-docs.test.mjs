import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildDocs, renderMarkdown, resolveLink, slugify, REPO_URL } from './build-docs.mjs';

const pages = [
    { file: 'README.md', slug: '', nav: 'Overview', group: 'Start' },
    { file: 'pipeline.md', slug: 'pipeline', nav: 'The pipeline', group: 'Use' },
];

test('heading ids match GitHub, so anchors work in both places', () => {
    assert.equal(slugify('After the release'), 'after-the-release');
    assert.equal(slugify('`tofu plan` and `apply`'), 'tofu-plan-and-apply');
    assert.equal(slugify('Plans and billing!'), 'plans-and-billing');
});

test('links between pages become routes, other repository files go to the repository', () => {
    assert.equal(resolveLink('pipeline.md#approval', 'README.md', pages).href, '/docs/pipeline#approval');
    assert.equal(resolveLink('README.md', 'pipeline.md', pages).href, '/docs');
    assert.equal(resolveLink('../.env.example', 'pipeline.md', pages).href, `${REPO_URL}/blob/main/.env.example`);
    assert.equal(resolveLink('../charts/orbitron', 'pipeline.md', pages).href, `${REPO_URL}/blob/main/charts/orbitron`);
    assert.equal(resolveLink('https://example.com/x', 'pipeline.md', pages).href, 'https://example.com/x');
    assert.equal(resolveLink('#approval', 'pipeline.md', pages).href, '#approval');
    assert.throws(() => resolveLink('missing.md', 'README.md', pages), /not in the documentation/);
    assert.throws(() => resolveLink('../../etc/passwd', 'README.md', pages), /outside the repository/);
});

test('result labels become stamps and other inline code is escaped', () => {
    const { html } = renderMarkdown('# T\n\nScans are `NOT RUN`, prices `LIVE`, and `a<b` stays code.', pages[1], pages);
    assert.match(html, /<span class="stamp notrun">NOT RUN<\/span>/);
    assert.match(html, /<span class="stamp real">LIVE<\/span>/);
    assert.match(html, /<code>a&lt;b<\/code>/);
});

test('HTML written in the Markdown is shown as text', () => {
    const { html } = renderMarkdown('# T\n\n<script>alert(1)</script>\n\nA <img src=x onerror=alert(1)> inline.', pages[1], pages);
    assert.doesNotMatch(html, /<script|<img/);
    assert.match(html, /&lt;script&gt;/);
});

test('title, description, contents and code blocks', () => {
    const md = '# The pipeline\n\nEach deployment runs these stages.\n\n## Approval\n\nText.\n\n## Approval\n\n```bash\n# a comment\ndocker compose up  # trailing\n```\n';
    const r = renderMarkdown(md, pages[1], pages);
    assert.equal(r.title, 'The pipeline');
    assert.equal(r.description, 'Each deployment runs these stages.');
    assert.deepEqual(r.toc, [{ id: 'approval', text: 'Approval' }, { id: 'approval-1', text: 'Approval' }]);
    assert.match(r.html, /<pre class="dx-code" tabindex="0" data-lang="bash"><code><span class="c"># a comment<\/span>\ndocker compose up<span class="c">  # trailing<\/span><\/code><\/pre>/);
});

test('a broken anchor or an unlisted page stops the build', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-'));
    const out = path.join(dir, 'out.json');
    fs.writeFileSync(path.join(dir, 'README.md'), '# Overview\n\nSee [approval](pipeline.md#nowhere).\n');
    fs.writeFileSync(path.join(dir, 'pipeline.md'), '# The pipeline\n\n## Approval\n');
    await assert.rejects(buildDocs({ docsDir: dir, outFile: out, pages }), /"#nowhere" is not a heading of docs\/pipeline.md/);

    fs.writeFileSync(path.join(dir, 'README.md'), '# Overview\n\nSee [approval](pipeline.md#approval).\n');
    fs.writeFileSync(path.join(dir, 'extra.md'), '# Extra\n');
    await assert.rejects(buildDocs({ docsDir: dir, outFile: out, pages }), /Add these to PAGES.*extra\.md/);

    fs.rmSync(path.join(dir, 'extra.md'));
    const built = await buildDocs({ docsDir: dir, outFile: out, pages });
    assert.equal(built.length, 2);
    assert.match(JSON.parse(fs.readFileSync(out, 'utf8')).pages[0].html, /href="\/docs\/pipeline#approval"/);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('Mermaid diagrams are drawn to SVG at build time', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-'));
    fs.writeFileSync(path.join(dir, 'README.md'), '# Overview\n\n```mermaid\nflowchart LR\n  accTitle: Two boxes\n  A --> B\n```\n');
    fs.writeFileSync(path.join(dir, 'pipeline.md'), '# The pipeline\n');
    const [overview] = await buildDocs({ docsDir: dir, outFile: path.join(dir, 'out.json'), pages });
    assert.match(overview.html, /<figure class="dx-diagram"><svg [^>]*role="img"/);
    assert.doesNotMatch(overview.html, /```|flowchart LR/);
    fs.rmSync(dir, { recursive: true, force: true });
});
