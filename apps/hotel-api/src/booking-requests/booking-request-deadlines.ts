import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { CLOCK, type Clock } from '../common/clock';
import { DB, type Db } from '../db/tokens';
import { BookingRequestsService, REQUEST_COLUMNS, type RequestRow } from './booking-requests.service';
import { WidgetSettingsService } from './widget-settings.service';

export const DEADLINES_TICK_MS = 60_000;

/**
 * The two deadlines of a booking request (plan R9), counted from when the hub
 * received it from the guest: after request_reply_hours the guest gets one
 * "still working on it" message; after request_expire_hours the request
 * expires, the guest is told and so is the hub. The same timer sends the
 * public settings to the hub when they change (WidgetSettingsService.tick).
 */
@Injectable()
export class BookingRequestDeadlines implements OnModuleDestroy {
  private readonly log = new Logger('BookingRequests');
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly requests: BookingRequestsService,
    private readonly widget: WidgetSettingsService,
  ) {}

  /** Called by startServices; never throws. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.runOnce(), DEADLINES_TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.tick(this.clock());
      await this.widget.tick();
    } catch (err) {
      this.log.warn(`booking request tick failed: ${err instanceof Error ? err.name : 'error'}`);
    } finally {
      this.running = false;
    }
  }

  /**
   * Expiry first (a request past both deadlines only expires), then reminders.
   * Rows a decision holds right now are skipped (SKIP LOCKED) and the
   * status = 'new' condition is checked again under the lock, so a request is
   * never both confirmed and expired.
   */
  async tick(now: Date): Promise<void> {
    const at = now.toISOString();
    await this.db.transaction(async (tx) => {
      const { rows: expired } = await tx.execute<RequestRow>(sql`
        UPDATE booking_request br SET status = 'expired', decided_at = ${at}::timestamptz
          FROM (SELECT b.id FROM booking_request b
                  LEFT JOIN property_settings s ON s.property_id = b.property_id
                 WHERE b.status = 'new'
                   AND b.received_at + make_interval(hours => COALESCE(s.request_expire_hours, 24)) <= ${at}::timestamptz
                   FOR UPDATE OF b SKIP LOCKED) due
         WHERE br.id = due.id AND br.status = 'new'
        RETURNING ${REQUEST_COLUMNS}`);
      for (const r of expired) {
        await this.requests.mailGuest(tx, r, 'booking_request_expired', null);
        await this.requests.sendOutcome(tx, r, 'expired');
      }

      const { rows: late } = await tx.execute<RequestRow>(sql`
        UPDATE booking_request br SET reminded_at = ${at}::timestamptz
          FROM (SELECT b.id FROM booking_request b
                  LEFT JOIN property_settings s ON s.property_id = b.property_id
                 WHERE b.status = 'new' AND b.reminded_at IS NULL
                   AND b.received_at + make_interval(hours => COALESCE(s.request_reply_hours, 2)) <= ${at}::timestamptz
                   FOR UPDATE OF b SKIP LOCKED) due
         WHERE br.id = due.id AND br.status = 'new' AND br.reminded_at IS NULL
        RETURNING ${REQUEST_COLUMNS}`);
      for (const r of late) await this.requests.mailGuest(tx, r, 'booking_request_pending', null);
    });
  }
}
