/** LIVE_PRICING is a comma list of providers whose prices are fetched live, e.g. "aws,azure". Empty/unset = static model. */
export const liveEnabled = (provider: string): boolean =>
    (process.env.LIVE_PRICING || '')
        .split(',')
        .map((x) => x.trim().toLowerCase())
        .includes(provider);
