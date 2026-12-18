import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { allDocs, docHref, type DocPage } from '@/lib/docs';

function groups(pages: DocPage[]) {
    const out: { name: string; pages: DocPage[] }[] = [];
    for (const p of pages) {
        const g = out.find((x) => x.name === p.group);
        if (g) g.pages.push(p);
        else out.push({ name: p.group, pages: [p] });
    }
    return out;
}

function PageList({ current }: { current: string }) {
    return groups(allDocs()).map((g) => (
        <div className="dx-group" key={g.name}>
            <p className="dx-group-name">{g.name}</p>
            <ul>
                {g.pages.map((p) => (
                    <li key={p.slug}>
                        <Link href={docHref(p.slug)} aria-current={p.slug === current ? 'page' : undefined}>
                            {p.nav}
                        </Link>
                    </li>
                ))}
            </ul>
        </div>
    ));
}

export function docMetadata(slug: string): Metadata {
    const page = allDocs().find((p) => p.slug === slug);
    if (!page) return {};
    return {
        title: slug ? `${page.nav}: Orbitron documentation` : 'Orbitron documentation',
        description: page.description,
    };
}

/** A documentation page: the page list, the article, its contents and the way on. */
export function DocsView({ slug }: { slug: string }) {
    const pages = allDocs();
    const index = pages.findIndex((p) => p.slug === slug);
    if (index < 0) notFound();
    const page = pages[index];
    const prev = pages[index - 1];
    const next = pages[index + 1];

    return (
        <div className="ln-wrap dx">
            <aside className="dx-side" aria-label="Documentation">
                <nav aria-label="Documentation pages">
                    <PageList current={slug} />
                </nav>
            </aside>

            <details className="dx-mobile-nav">
                <summary>
                    <span>Documentation</span>
                    <b>{page.nav}</b>
                </summary>
                <nav aria-label="Documentation pages">
                    <PageList current={slug} />
                </nav>
            </details>

            <article className="dx-body">
                {/* rendered at build time from the repository's docs/ by scripts/build-docs.mjs, which escapes any HTML in the Markdown */}
                <div dangerouslySetInnerHTML={{ __html: page.html }} />

                <nav className="dx-pager" aria-label="Previous and next page">
                    {prev ? (
                        <Link href={docHref(prev.slug)} rel="prev">
                            <span>Previous</span>
                            {prev.nav}
                        </Link>
                    ) : (
                        <span />
                    )}
                    {next && (
                        <Link href={docHref(next.slug)} rel="next" className="next">
                            <span>Next</span>
                            {next.nav}
                        </Link>
                    )}
                </nav>
            </article>

            {page.toc.length > 1 && (
                <nav className="dx-toc" aria-label="On this page">
                    <p>On this page</p>
                    <ul>
                        {page.toc.map((h) => (
                            <li key={h.id}>
                                <a href={`#${h.id}`}>{h.text}</a>
                            </li>
                        ))}
                    </ul>
                </nav>
            )}
        </div>
    );
}
