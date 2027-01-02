// Actions that keep working after the licence expires in safe_mode (SPEC
// section 7, rule 6). This is a legal and operational list, not a commercial
// one: a hotel must still see who is in the house and what was agreed.
//
// Hotel spec section 9: in safe mode the guests in the house can still be
// checked out, their open folios paid and documented, and the day closed;
// nothing new is sold or changed. 1c adds eturista.check_out and export.run.
export const SAFE_MODE_ALLOWED: ReadonlySet<string> = new Set([
  'calendar.view',
  'reservation.view',
  'unit.view',
  'rate.view',
  'user.view',
  // 1b: who is staying (the guest list) stays readable after expiry.
  'guest.view',
  // 1b: the guests in the house leave and pay; their documents can be issued.
  'stay.check_out',
  'folio.view',
  'folio.pay',
  'folio.document',
  // Training lines (0045): a training charge holds the payment and the check-out (409 training_charges_open) until it
  // is reversed, so its storno must work wherever they do. The route lets a real line through only when folio.correct
  // would pass (FolioService.reverseLine, refusalFor), so a real storno stays blocked as before.
  'folio.line.reverse',
  // 1b: without a day close, nights of the guests in the house stop being
  // posted and a folio cannot be settled (plan, open question 1; Ruling 5).
  'business_day.view',
  // The open day alone (GET /business-day), split from business_day.view so a lock can leave it open (see below).
  'business_day.status',
  'business_day.close',
  // 1b: reading only; settings.manage, legal_profile.manage, stay.check_in,
  // guest.manage, folio.charge, folio.correct (payment voids, and the storno of a real line inside folio.line.reverse)
  // and message.resend stay out.
  'settings.view',
  'legal_profile.view',
  'message.view',
  // Phase 2: the housekeeping board is read only; hk.update stays blocked.
  'hk.view',
  // Phase 2: the maintenance list is read only; maint.manage stays blocked.
  'maint.view',
  // Phase 2: companies are read only; company.manage stays blocked.
  'company.view',
  // Phase 3: reading only. Requests from the hub are still received and kept
  // (they arrive by message, not by route), but request.decide stays blocked,
  // as do every *.manage, site.edit, site.publish and card_link.create.
  'request.view',
  'gallery.view',
  'site.view',
  'ips.view',
  'portal.view',
  // Phase 4i: the iCal feed list is read only. An expired licence stops every pull, the manual
  // refresh too (owner decision 20.12.2026), and the blocks stay; ical.refresh, ical.manage and
  // ical.convert are blocked.
  'ical.view',
  // Reports: reading only (owner decision 22.12.2026). They show what was booked and sold, create
  // nothing and work after expiry; the licence module is still checked (hotel.core, hotel.folio).
  'report.occupancy',
  'report.revenue',
  'report.tax',
  // Real expiry only (owner decision 22.12.2026, "reading stays after expiry"): the lists of the settings screens and
  // the cleaner's own task list are read only; the matching *.manage, cleaner.task (done), card_link.create stay blocked.
  'cleaner.view',
  'cleaner.task.view',
  'hub.view',
  'pos.device.view',
  'widget.view',
  'card_link.view',
  // Real expiry only: the public cleaner link stays readable (cleaner.task.view), so the owner must be able to cut it
  // off. Only the routes that rotate or deactivate a token; issuing a link and every other change stay blocked.
  'cleaner.link.revoke',
  // Automation keys (docs/contracts/mcp-keys.md), same reasoning: the owner sees the keys and can revoke one after
  // a real expiry; making a key (mcp_key.manage) stays blocked.
  'mcp_key.view',
  'mcp_key.revoke',
  // e-Turista (spec 9): the list and the export stay readable, and a guest who leaves is still reported out;
  // eturista.check_in stays blocked (nobody new moves in).
  'eturista.view',
  'eturista.export',
  'eturista.check_out',
]);

// A suspended or cancelled subscription locks reading too (it is not an expiry, so "reading stays after expiry"
// does not apply). Only what the guest already in the house needs is left as it was, by the owner's confirmed
// decision of 2026-12-23 (docs/contracts/admin-panel.md): check-out, payment, documents and closing the day.
// These still go through the normal resolver, so the licence's own expiry_mode and modules apply to them.
// Owner decisions of 2026-12-28, e-Turista: the check-out report of a guest who leaves (Q3) and the list
// (eturista.view), which the service scopes to departures on the open business day and redacts (EturistaService.queue).
// eturista.check_in and eturista.export stay locked.
// Owner decision of 2026-12-28: the open day the close sends (GET /business-day, business_day.status: the day, its
// blockers by reservation number and unit, and counts; no guest data) is read with it. The closed days and their
// reports (business_day.view) stay locked.
// 2026-12-28 (training lines): folio.line.reverse, the storno of a training line, without which a folio with a training
// charge can be neither paid nor checked out; a real line is still refused with licence_suspended / licence_revoked
// (FolioService.reverseLine asks refusalFor about folio.correct).
export const SUSPENDED_STILL_ALLOWED: ReadonlySet<string> = new Set([
  'stay.check_out',
  'folio.pay',
  'folio.document',
  'folio.line.reverse',
  'business_day.status',
  'business_day.close',
  'eturista.check_out',
  'eturista.view',
]);

// Owner decision of 2026-12-28 (D1): under a lock an automation key gets nothing new (rule of 2026-12-27), so the open
// day stays locked for a key; a person with a session reads it. A key outside a lock is not affected.
export const SUSPENDED_SESSION_ONLY: ReadonlySet<string> = new Set(['business_day.status']);

// Owner decision of 2026-12-27 ("Recepcija sme da vidi goste radi odjave"): under a suspension or a revocation the
// front desk may read the guests in the house and their folios, as far as the check-out and payment screens need.
// Only on routes marked @InHouseRead (an action alone would also open the search, the quote and the other lists),
// only for a signed-in person, and the handler answers for in-house stays only (InHouseGate), without the holder's
// e-mail, phone or note. Everything else stays locked: arrivals, new reservations, changes and check-in. Not in
// SUSPENDED_STILL_ALLOWED: these keep going through the resolver too, so hard_lock still locks them.
// Owner decision of 2026-12-27 as well: "MCP must not touch money" (automation keys never reach the payment, refund
// or document routes: none of them carries @AllowApiKey). Do not add it to a route for the actions listed above.
export const SUSPENDED_IN_HOUSE_READ: ReadonlySet<string> = new Set(['reservation.view', 'folio.view']);

/** subscription_status values that lock the licence whatever its dates (the library evaluates them as EXPIRED). */
export const LOCKING_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set(['suspended', 'cancelled']);
