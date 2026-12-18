import fs from 'node:fs';
import path from 'node:path';

/** One page of docs/, rendered by scripts/build-docs.mjs. */
export interface DocPage {
    slug: string;
    nav: string;
    group: string;
    source: string;
    title: string;
    description: string;
    toc: { id: string; text: string }[];
    html: string;
}

let pages: DocPage[] | null = null;

/** The pages in reading order. They are read once, at build time: every docs route is static. */
export function allDocs(): DocPage[] {
    if (!pages) {
        const file = path.join(process.cwd(), '.docs', 'pages.json');
        if (!fs.existsSync(file)) {
            throw new Error('The documentation is not rendered yet. Run "npm run docs" (npm run build and npm run dev run it first).');
        }
        pages = (JSON.parse(fs.readFileSync(file, 'utf8')) as { pages: DocPage[] }).pages;
    }
    return pages;
}

export const docHref = (slug: string) => (slug ? `/docs/${slug}` : '/docs');
