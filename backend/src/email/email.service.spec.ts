import { EmailService, paragraphs } from './email.service';

describe('EmailService', () => {
    const make = () => {
        const svc = new EmailService({ get: (_k: string, d?: unknown) => d } as any);
        const sendMail = jest.fn(async () => ({}));
        (svc as any).transporter = { sendMail };
        return { svc, sendMail };
    };

    it('sends the same lines as escaped HTML and as plain text', async () => {
        const { svc, sendMail } = make();
        await svc.send('ops@example.test', 'Subject', ['Tom & Jerry <ops>', 'Second line']);
        const mail = (sendMail.mock.calls[0] as any[])[0];
        expect(mail.html).toBe(paragraphs(['Tom & Jerry <ops>', 'Second line']));
        expect(mail.html).toContain('Tom &amp; Jerry &lt;ops&gt;');
        // the text part is the lines themselves, never HTML with its tags cut out
        expect(mail.text).toBe('Tom & Jerry <ops>\n\nSecond line');
    });

    it('writes to the log instead when no SMTP server is set', async () => {
        const svc = new EmailService({ get: (_k: string, d?: unknown) => d } as any);
        svc.onModuleInit();
        await expect(svc.send('ops@example.test', 'Subject', ['line'])).resolves.toBeUndefined();
    });
});
