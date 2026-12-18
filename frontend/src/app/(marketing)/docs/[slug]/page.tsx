import { DocsView, docMetadata } from '@/components/docs/DocsView';
import { allDocs } from '@/lib/docs';

// every page is rendered at build time; anything else is a 404
export const dynamicParams = false;

export function generateStaticParams() {
    return allDocs()
        .filter((p) => p.slug)
        .map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
    const { slug } = await params;
    return docMetadata(slug);
}

export default async function DocPage({ params }: { params: Promise<{ slug: string }> }) {
    const { slug } = await params;
    return <DocsView slug={slug} />;
}
