export interface Variable {
    name: string;
    value: string;
}

/**
 * The variables in the text of a .env file: comments, `export` and quotes as dotenv reads them. A value that spans lines
 * is not supported, here or by the runner; `skipped` holds the numbers of the lines that gave nothing.
 */
export function parseEnvFile(text: string): { variables: Variable[]; skipped: number[] } {
    const found = new Map<string, string>();
    const skipped: number[] = [];
    text.split(/\r?\n|\r/).forEach((raw, i) => {
        const line = raw.trim();
        if (!line || line.startsWith('#')) return;
        const pair = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
        const quote = pair?.[2][0];
        if (pair && (quote === '"' || quote === "'" || quote === '`')) {
            const end = pair[2].indexOf(quote, 1);
            if (end > 0) found.set(pair[1], pair[2].slice(1, end));
            else skipped.push(i + 1);
        } else if (pair) {
            found.set(pair[1], pair[2].replace(/(^|\s)#.*$/, '').trim());
        } else {
            skipped.push(i + 1);
        }
    });
    return { variables: [...found].map(([name, value]) => ({ name, value })), skipped };
}
