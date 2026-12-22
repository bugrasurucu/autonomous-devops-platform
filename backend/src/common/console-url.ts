/** The console's address for redirects. FRONTEND_URL may list several allowed origins; the first one is the console. */
export function consoleUrl(): string {
    return (process.env.FRONTEND_URL || 'http://localhost:3000').split(',')[0].trim().replace(/\/$/, '');
}
