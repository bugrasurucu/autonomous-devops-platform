#!/usr/bin/env node
/**
 * Turns the repository's docs/*.md into the pages the web console serves at /docs.
 *
 * The Markdown in docs/ stays the only source: GitHub renders it as it is, and this script renders the same files
 * for the site at build time (npm run build and npm run dev run it first). Links between pages become /docs routes,
 * links to other repository files go to the repository, Mermaid diagrams become inline SVG, and the result labels
 * (`REAL`, `NOT RUN`, ...) become the same stamps the console uses. A page missing from the list below, a link to a
 * page that does not exist or to a heading that does not exist stops the build.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Marked, Renderer, TextRenderer } from 'marked';

export const REPO_URL = 'https://github.com/bugrasurucu/autonomous-devops-platform';

/** Every page, in reading order. `file` is relative to docs/; the slug '' is /docs itself. */
export const PAGES = [
    { file: 'README.md', slug: '', nav: 'Overview', group: 'Start here' },
    { file: 'getting-started.md', slug: 'getting-started', nav: 'Getting started', group: 'Start here' },
    { file: 'what-is-real.md', slug: 'what-is-real', nav: 'What is real', group: 'Start here' },
    { file: 'pipeline.md', slug: 'pipeline', nav: 'The pipeline', group: 'Using Orbitron' },
    { file: 'incidents.md', slug: 'incidents', nav: 'Incidents and notifications', group: 'Using Orbitron' },
    { file: 'aws-accounts.md', slug: 'aws-accounts', nav: 'Your AWS account', group: 'Using Orbitron' },
    { file: 'keyless-cloud-access.md', slug: 'keyless-cloud-access', nav: 'Keyless cloud access', group: 'Using Orbitron' },
    { file: 'configuration.md', slug: 'configuration', nav: 'Configuration', group: 'Running it' },
    { file: 'self-hosting.md', slug: 'self-hosting', nav: 'Self-hosting', group: 'Running it' },
    { file: 'security.md', slug: 'security', nav: 'Security model', group: 'Running it' },
    { file: 'architecture.md', slug: 'architecture', nav: 'Architecture', group: 'Reference' },
    { file: 'api.md', slug: 'api', nav: 'API', group: 'Reference' },
    { file: 'design-notes.md', slug: 'design-notes', nav: 'Design notes', group: 'Reference' },
];

/** Inline code that is exactly one of these is drawn as the console's stamp for it. */
const STAMPS = { REAL: 'real', LIVE: 'real', FAILED: 'failed', HELD: 'held', 'NOT RUN': 'notrun', ESTIMATE: 'notrun' };

export const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** GitHub's heading ids, so an anchor works the same on GitHub and on the site. */
export function slugify(text) {
    return text
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .replace(/\s/g, '-');
}

export const routeFor = (slug) => (slug ? `/docs/${slug}` : '/docs');

/**
 * Where a link in docs/<from> should point on the site. Returns the href, plus the page and heading it relies on so
 * the caller can check them once every page is known.
 */
export function resolveLink(href, from, pages = PAGES) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return { href };
    const [target, hash = ''] = href.split('#');
    if (!target) return { href, page: pages.find((p) => p.file === from), hash };
    const repoPath = path.posix.normalize(path.posix.join('docs', path.posix.dirname(from), target));
    if (repoPath.startsWith('../')) throw new Error(`${from}: "${href}" points outside the repository`);
    if (repoPath.startsWith('docs/') && repoPath.endsWith('.md')) {
        const page = pages.find((p) => p.file === repoPath.slice('docs/'.length));
        if (!page) throw new Error(`${from}: "${href}" links to a page that is not in the documentation`);
        return { href: routeFor(page.slug) + (hash ? `#${hash}` : ''), page, hash };
    }
    if (repoPath === 'docs' || repoPath === 'docs/') return { href: '/docs' };
    // any other file of the repository: its source on GitHub (GitHub sends folders from blob/ to tree/)
    return { href: `${REPO_URL}/blob/main/${repoPath.replace(/\/$/, '')}${hash ? `#${hash}` : ''}` };
}

/** A bash or YAML line with its comment dimmed; the comment starts a line or follows two spaces. */
function highlight(code, lang) {
    if (!['bash', 'sh', 'shell', 'yaml', 'yml', ''].includes(lang)) return escapeHtml(code);
    return code
        .split('\n')
        .map((line) => {
            const m = line.match(/^(\s*)(#.*)$/) ?? line.match(/^(.*?\S)(\s{2,}#.*)$/);
            if (!m) return escapeHtml(line);
            return `${escapeHtml(m[1])}<span class="c">${escapeHtml(m[2])}</span>`;
        })
        .join('\n');
}

/** Renders one page. Diagrams come back as placeholders with their sources, to be drawn afterwards. */
export function renderMarkdown(markdown, page, pages = PAGES) {
    const toc = [];
    const ids = new Set();
    const links = [];
    const diagrams = [];
    let title = '';
    let description = '';
    const base = new Renderer();
    const plain = new TextRenderer();

    const marked = new Marked({ gfm: true });
    marked.use({
        renderer: {
            heading({ tokens, depth }) {
                const text = this.parser.parseInline(tokens, plain);
                const inner = this.parser.parseInline(tokens);
                if (depth === 1) {
                    title ||= text;
                    return `<h1>${inner}</h1>\n`;
                }
                let id = slugify(text);
                for (let n = 1; ids.has(id); n++) id = `${slugify(text)}-${n}`;
                ids.add(id);
                if (depth === 2) toc.push({ id, text });
                return `<h${depth} id="${id}"><a href="#${id}">${inner}</a></h${depth}>\n`;
            },
            paragraph({ tokens }) {
                if (!description) description = this.parser.parseInline(tokens, plain).replace(/\s+/g, ' ').trim();
                return `<p>${this.parser.parseInline(tokens)}</p>\n`;
            },
            link({ href, title: linkTitle, tokens }) {
                const resolved = resolveLink(href, page.file, pages);
                if (resolved.page) links.push(resolved);
                const external = /^https?:/.test(resolved.href);
                const t = linkTitle ? ` title="${escapeHtml(linkTitle)}"` : '';
                return `<a href="${escapeHtml(resolved.href)}"${t}${external ? ' rel="noopener"' : ''}>${this.parser.parseInline(tokens)}</a>`;
            },
            codespan({ text }) {
                const stamp = STAMPS[text];
                return stamp ? `<span class="stamp ${stamp}">${escapeHtml(text)}</span>` : `<code>${escapeHtml(text)}</code>`;
            },
            code({ text, lang = '' }) {
                const language = (lang || '').split(/\s/)[0].toLowerCase();
                if (language === 'mermaid') {
                    diagrams.push(text);
                    return `<!--diagram:${diagrams.length - 1}-->\n`;
                }
                const label = language && language !== 'text' ? ` data-lang="${escapeHtml(language)}"` : '';
                // tabindex: a long line scrolls sideways, and keyboard users must be able to scroll it too
                return `<pre class="dx-code" tabindex="0"${label}><code>${highlight(text, language)}</code></pre>\n`;
            },
            table(token) {
                return `<div class="dx-table" role="region" aria-label="Table" tabindex="0">${base.table.call(this, token)}</div>\n`;
            },
            // the page is inserted as HTML, so HTML written in the Markdown is shown as text, never run
            html({ text }) {
                return escapeHtml(text);
            },
        },
    });

    const html = marked.parse(markdown, { async: false });
    if (!title) throw new Error(`${page.file}: the page needs a "# " title`);
    if (description.length > 180) description = `${description.slice(0, 177).replace(/\s+\S*$/, '')}...`;
    return { html, title, description, toc, ids: [...ids], links, diagrams };
}

/** Mermaid draws the diagrams to SVG here, at build time, so no diagram code reaches the browser. */
async function drawDiagrams(rendered, slug) {
    if (!rendered.diagrams.length) return rendered.html;
    const { default: mermaid } = await import('mermaid');
    let html = rendered.html;
    for (const [i, source] of rendered.diagrams.entries()) {
        const { svg, warnings } = await mermaid.render(`diagram-${slug || 'overview'}-${i + 1}`, source);
        if (warnings?.length) console.warn(`docs/${slug || 'README'}: diagram ${i + 1}:`, warnings.map((w) => w.message ?? w).join('; '));
        html = html.replace(`<!--diagram:${i}-->`, `<figure class="dx-diagram">${svg}</figure>`);
    }
    return html;
}

export async function buildDocs({ docsDir, outFile, pages = PAGES }) {
    if (!fs.existsSync(path.join(docsDir, 'README.md'))) {
        throw new Error(`No documentation at ${docsDir}. In Docker, build the web image with --build-context docs=./docs (docker compose does).`);
    }
    const onDisk = fs
        .readdirSync(docsDir, { recursive: true })
        .map((f) => String(f).split(path.sep).join('/'))
        .filter((f) => f.endsWith('.md'));
    const unlisted = onDisk.filter((f) => !pages.some((p) => p.file === f));
    if (unlisted.length) throw new Error(`Add these to PAGES in scripts/build-docs.mjs: ${unlisted.join(', ')}`);

    const out = [];
    const headingIds = new Map();
    const checks = [];
    for (const page of pages) {
        const file = path.join(docsDir, page.file);
        if (!fs.existsSync(file)) throw new Error(`docs/${page.file} is listed in PAGES but does not exist`);
        const rendered = renderMarkdown(fs.readFileSync(file, 'utf8'), page, pages);
        out.push({
            slug: page.slug,
            nav: page.nav,
            group: page.group,
            source: `docs/${page.file}`,
            title: rendered.title,
            description: rendered.description,
            toc: rendered.toc,
            html: await drawDiagrams(rendered, page.slug),
        });
        headingIds.set(page.slug, rendered.ids);
        for (const link of rendered.links) checks.push({ from: page.file, ...link });
    }
    for (const { from, page, hash } of checks) {
        if (hash && !headingIds.get(page.slug).includes(hash)) {
            throw new Error(`docs/${from}: "#${hash}" is not a heading of docs/${page.file}`);
        }
    }
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify({ pages: out }));
    return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const docsDir = process.env.DOCS_DIR ?? path.resolve(here, '../../docs');
    const outFile = path.resolve(here, '../.docs/pages.json');
    buildDocs({ docsDir, outFile })
        .then((pages) => console.log(`docs: ${pages.length} pages from ${docsDir}`))
        .catch((err) => {
            console.error(`docs: ${err.message}`);
            process.exit(1);
        });
}
