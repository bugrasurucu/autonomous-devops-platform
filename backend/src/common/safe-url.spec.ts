import { assertPublicHttpsUrl, isPrivateAddress } from './safe-url';

describe('safe outgoing URLs', () => {
    it.each([
        '127.0.0.1',
        '10.1.2.3',
        '172.16.0.1',
        '172.31.255.255',
        '192.168.1.1',
        '169.254.169.254',
        '100.64.0.1',
        '0.0.0.0',
        '::1',
        'fd00::1',
        'fe80::1',
        '::ffff:127.0.0.1',
        '224.0.0.1',
    ])('treats %s as private', (ip) => expect(isPrivateAddress(ip)).toBe(true));

    it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111'])('treats %s as public', (ip) => expect(isPrivateAddress(ip)).toBe(false));

    it('accepts a public https address', async () => {
        await expect(assertPublicHttpsUrl('https://1.1.1.1/hook')).resolves.toBeInstanceOf(URL);
    });

    it.each([
        ['http://1.1.1.1/hook', 'https'],
        ['https://169.254.169.254/latest/meta-data', 'private'],
        ['https://[::1]:4600/v1/run', 'private'],
        ['https://user:pw@1.1.1.1/', 'credentials'],
        ['not a url', 'valid'],
    ])('rejects %s', async (url, why) => {
        await expect(assertPublicHttpsUrl(url)).rejects.toThrow(why);
    });
});
