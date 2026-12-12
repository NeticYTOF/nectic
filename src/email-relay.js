import { createTransport } from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { log } from './log.js';

export const INSTINCT_ADDRESS = '1mktnl@mail.instinct.com';

function header(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return String(headers.get(name) || '');
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? String(headers[key]) : '';
}

export function validateInboundMail({ headers, config }) {
  const secret = header(headers, 'x-nectic-secret');
  const expected = config.mail.sharedSecret || config.relaySharedSecret;
  if (!secret || secret !== expected) return false;
  const from = header(headers, 'from');
  if (config.mail.expectedFrom && !from.includes(config.mail.expectedFrom)) return false;
  return true;
}

export function createEmailRelay({ config, relay, isThreadCurrent }) {
  const mail = config.mail;

  async function sendEscalation({ requestId, text }) {
    const transport = createTransport({
      host: mail.smtpHost,
      port: mail.smtpPort,
      secure: mail.smtpPort === 465,
      auth: { user: mail.smtpUser, pass: mail.smtpPass }
    });
    await transport.sendMail({
      from: mail.from,
      to: INSTINCT_ADDRESS,
      subject: 'nectic request ' + requestId,
      text: typeof text === 'string' ? text : '',
      headers: {
        'x-nectic-request-id': requestId,
        'x-nectic-secret': mail.sharedSecret || config.relaySharedSecret
      }
    });
    log('email_relay_sent', { request_id: requestId });
  }

  async function start() {
    const client = new ImapFlow({
      host: mail.imapHost,
      port: mail.imapPort,
      secure: mail.imapPort === 993,
      auth: { user: mail.smtpUser, pass: mail.smtpPass },
      logger: false
    });
    await client.connect();
    const mailbox = await client.mailboxOpen('INBOX');
    for await (const message of client.fetch('UNSEEN', { source: true })) {
      const parsed = await simpleParser(message.source);
      if (!validateInboundMail({ headers: parsed.headers, config })) continue;
      const requestId = header(parsed.headers, 'x-nectic-request-id');
      await relay.postReply({
        requestId,
        text: parsed.text,
        secret: header(parsed.headers, 'x-nectic-secret'),
        from: header(parsed.headers, 'from'),
        messageId: parsed.messageId,
        isThreadCurrent
      });
    }
    log('email_relay_poll', { mailbox: mailbox.name });
    await client.logout();
  }

  return { sendEscalation, start };
}
