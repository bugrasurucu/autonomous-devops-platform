import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { escapeHtml } from '../common/escape';

/**
 * Sends mail through the SMTP server in SMTP_HOST. Without one, messages are written to the log
 * instead of being sent, so a local setup never talks to an outside mail service.
 */
@Injectable()
export class EmailService implements OnModuleInit {
    private readonly logger = new Logger(EmailService.name);
    private transporter: nodemailer.Transporter | null = null;
    private from = '"Orbitron" <noreply@localhost>';

    constructor(private readonly config: ConfigService) {}

    onModuleInit() {
        const host = this.config.get<string>('SMTP_HOST');
        if (!host) {
            this.logger.log('SMTP_HOST is not set: email is written to the log, not sent');
            return;
        }
        this.transporter = nodemailer.createTransport({
            host,
            port: Number(this.config.get('SMTP_PORT', 587)),
            secure: String(this.config.get('SMTP_SECURE', 'false')) === 'true',
            auth: this.config.get('SMTP_USER') ? { user: this.config.get('SMTP_USER'), pass: this.config.get('SMTP_PASS') } : undefined,
        });
        this.from = this.config.get('SMTP_FROM') || this.from;
    }

    /** `html` must already be escaped; use `paragraphs` to build it from plain text. */
    async send(to: string, subject: string, html: string) {
        if (!this.transporter) {
            this.logger.log(`email to ${to}: ${subject}`);
            return;
        }
        try {
            await this.transporter.sendMail({ from: this.from, to, subject, html, text: html.replace(/<[^>]+>/g, '') });
        } catch (e: any) {
            this.logger.error(`could not send email to ${to}: ${e?.message ?? e}`);
        }
    }

    sendWelcome(to: string, name: string) {
        const app = this.config.get('APP_URL') || this.config.get('FRONTEND_URL', 'http://localhost:3000').split(',')[0];
        return this.send(
            to,
            'Your Orbitron account',
            paragraphs([
                `Hello ${name},`,
                'Your account is ready. Point Orbitron at a repository and it writes the Dockerfile, infrastructure and CI workflow, scans and prices them, then builds and runs the app.',
                `Start here: ${app}/dashboard/deployments/new`,
            ]),
        );
    }
}

export function paragraphs(lines: string[]): string {
    return lines.map((l) => `<p style="font:15px/1.5 system-ui,sans-serif;color:#1c1f23">${escapeHtml(l)}</p>`).join('\n');
}
