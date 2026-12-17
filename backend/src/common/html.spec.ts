import { escapeHtml } from './html';

describe('escapeHtml', () => {
    it('neutralises markup and quotes', () => {
        expect(escapeHtml(`<img src=x onerror="alert('1')">&`)).toBe(
            '&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;',
        );
    });
    it('handles null/undefined and numbers', () => {
        expect(escapeHtml(undefined as any)).toBe('');
        expect(escapeHtml(5 as any)).toBe('5');
    });
});
