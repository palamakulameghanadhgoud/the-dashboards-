import nodemailer from 'nodemailer';
import type { Logger } from '../../utils/logger.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface Mailer {
  readonly configured: boolean;
  send(message: MailMessage): Promise<boolean>;
}

export interface MailerConfig {
  host: string | undefined;
  port: number;
  secure: boolean;
  user: string | undefined;
  pass: string | undefined;
  from: string | undefined;
  /** Without SMTP, log the full message (development only) so codes can still be tested. */
  logBodies: boolean;
}

export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  const shown = local.slice(0, Math.min(2, local.length));
  return `${shown}${'•'.repeat(Math.max(3, local.length - shown.length))}@${domain}`;
}

export function createMailer(config: MailerConfig, logger: Logger): Mailer {
  if (!config.host) {
    logger.warn('SMTP_HOST not set: emails are not sent (codes are written to the server log in development)');
    return {
      configured: false,
      async send(message) {
        if (config.logBodies) {
          logger.info({ to: message.to, subject: message.subject, body: message.text }, 'email (not sent: SMTP not configured)');
        } else {
          logger.warn({ to: maskEmail(message.to), subject: message.subject }, 'email dropped: SMTP not configured');
        }
        return false;
      },
    };
  }
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    ...(config.user ? { auth: { user: config.user, pass: config.pass ?? '' } } : {}),
  });
  const from = config.from ?? config.user ?? 'campus-assistant@localhost';
  return {
    configured: true,
    async send(message) {
      try {
        await transport.sendMail({ from, ...message });
        return true;
      } catch (err) {
        logger.error({ err, to: maskEmail(message.to), subject: message.subject }, 'email send failed');
        return false;
      }
    },
  };
}
