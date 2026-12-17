const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** For text from users or repositories placed into HTML email bodies. */
export function escapeHtml(value: unknown): string {
    return (typeof value === 'string' ? value : value === null || value === undefined ? '' : JSON.stringify(value)).replace(/[&<>"']/g, (c) => ENTITIES[c]);
}
