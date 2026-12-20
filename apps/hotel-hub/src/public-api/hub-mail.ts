import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RequestNew } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import { createTransport } from 'nodemailer';
import { DB, type Db, type Tx } from '../db/tokens';

// The "request received" mail to a guest, from the hub's own SMTP (HUB_SMTP_HOST,
// HUB_SMTP_PORT, HUB_SMTP_SECURE, HUB_SMTP_USER, HUB_SMTP_PASSWORD,
// HUB_MAIL_FROM). The row is written in the request's transaction and sent
// once after the commit; without SMTP it stays unsent with the reason
// `smtp_not_configured`, a failed send keeps `send_failed: <code>`.
//
// shortcut: a second, minimal outbox next to hotel-api's src/mail (one send
// attempt, no retry timer, no resend button); grow it into that pattern when
// the hub sends more than this one mail.

export const SMTP_TIMEOUT_MS = 20_000;

export interface Letter {
  language: 'sr' | 'en';
  subject: string;
  text: string;
}

interface Transport {
  sendMail(m: { from: string; to: string; subject: string; text: string }): Promise<unknown>;
}

function srDay(d: string): string {
  const [y, m, day] = d.split('-');
  return `${Number(day)}.${Number(m)}.${y}.`;
}

function enDay(d: string): string {
  return new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
}

/**
 * The mail in the request's language: Serbian for `sr`, English for every other language.
 * No text the visitor typed goes in (H-I3): the form takes any address, so a name or note
 * here would let anyone send their words, links included, from the hotel's mail server.
 * Dates, guest count, reply hours and the hotel's own name are all it carries.
 */
export function receivedLetter(p: RequestNew['payload'], replyHours: number, propertyName?: string): Letter {
  const guests = p.adults + p.children;
  // The hotel's name (settings.public), when the installation sent it: in the subject and as the signature.
  const name = propertyName?.replace(/\s+/g, ' ').trim();
  const named = (subject: string) => (name ? `${subject}: ${name}` : subject);
  const signature = name ? ['', name] : [];
  if (p.guest.language === 'sr') {
    return {
      language: 'sr',
      subject: named('Zahtev je primljen'),
      text: [
        `Dobar dan, ${p.guest.firstName}.`,
        '',
        `Primili smo Vaš zahtev za boravak od ${srDay(p.arrival)} do ${srDay(p.departure)} (gostiju: ${guests}).`,
        `Proveravamo raspoloživost i javljamo Vam se u roku od ${replyHours} h. Ovo još nije potvrda rezervacije.`,
        ...signature,
      ].join('\n'),
    };
  }
  return {
    language: 'en',
    subject: named('Request received'),
    text: [
      `Hello ${p.guest.firstName},`,
      '',
      `We have received your request for a stay from ${enDay(p.arrival)} to ${enDay(p.departure)} (guests: ${guests}).`,
      `We are checking availability and will reply within ${replyHours} h. This is not yet a booking confirmation.`,
      ...signature,
    ].join('\n'),
  };
}

function transportFrom(env: Record<string, string | undefined>, log: (line: string) => void): { transport: Transport; from: string } | null {
  const host = env.HUB_SMTP_HOST?.trim();
  const from = env.HUB_MAIL_FROM?.trim();
  const portText = env.HUB_SMTP_PORT?.trim() || '587';
  const port = Number(portText);
  if (!host || !from || !/^\d+$/.test(portText) || port < 1 || port > 65_535) {
    log('HUB_SMTP_HOST, HUB_MAIL_FROM ili HUB_SMTP_PORT nisu podešeni: mejlovi gostima se čuvaju, ali se ne šalju.');
    return null;
  }
  const user = env.HUB_SMTP_USER?.trim();
  const transport = createTransport({
    host,
    port,
    secure: env.HUB_SMTP_SECURE?.trim().toLowerCase() === 'true',
    ...(user ? { auth: { user, pass: env.HUB_SMTP_PASSWORD ?? '' } } : {}),
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: SMTP_TIMEOUT_MS,
  });
  return { transport, from };
}

@Injectable()
export class HubMail {
  private readonly log = new Logger('HubMail');
  /** null while SMTP is not configured; the e2e spec may set a fake. */
  smtp: { transport: Transport; from: string } | null = transportFrom(process.env, (line) => this.log.warn(line));

  constructor(@Inject(DB) private readonly db: Db) {}

  /** Writes the mail in the request's transaction; returns its id. */
  async record(tx: Tx, tenantId: string, requestId: string, to: string, letter: Letter): Promise<string> {
    const { rows } = await tx.execute<{ id: string }>(sql`
      INSERT INTO hub_mail (tenant_id, public_request_id, to_address, language, subject, body, last_error)
      VALUES (${tenantId}, ${requestId}, ${to}, ${letter.language}, ${letter.subject}, ${letter.text},
              ${this.smtp ? null : 'smtp_not_configured'})
      RETURNING id`);
    return rows[0].id;
  }

  /** One send attempt after the commit. Never throws; logs only the mail id and the error code. */
  async send(tenantId: string, id: string): Promise<void> {
    const smtp = this.smtp;
    if (!smtp) return;
    try {
      const { rows } = await this.db.execute<{ to_address: string; subject: string; body: string }>(sql`
        SELECT to_address, subject, body FROM hub_mail WHERE tenant_id = ${tenantId} AND id = ${id} AND sent_at IS NULL`);
      if (rows.length === 0) return;
      try {
        await smtp.transport.sendMail({ from: smtp.from, to: rows[0].to_address, subject: rows[0].subject, text: rows[0].body });
      } catch (err) {
        // The code or name only: an SMTP error message can quote the address.
        const code = String((err as { code?: unknown })?.code ?? (err as Error)?.name ?? 'error').slice(0, 60);
        this.log.warn(`mail ${id} not sent: ${code}`);
        await this.db.execute(sql`UPDATE hub_mail SET last_error = ${`send_failed: ${code}`} WHERE tenant_id = ${tenantId} AND id = ${id}`);
        return;
      }
      await this.db.execute(sql`UPDATE hub_mail SET sent_at = now(), last_error = NULL WHERE tenant_id = ${tenantId} AND id = ${id}`);
    } catch (err) {
      this.log.error(`mail ${id}: ${(err as Error)?.name ?? 'error'}`);
    }
  }
}
