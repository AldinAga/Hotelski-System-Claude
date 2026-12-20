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
  // 1b: without a day close, nights of the guests in the house stop being
  // posted and a folio cannot be settled (plan, open question 1; Ruling 5).
  'business_day.view',
  'business_day.close',
  // 1b: reading only; settings.manage, legal_profile.manage, stay.check_in,
  // guest.manage, folio.charge, folio.correct and message.resend stay out.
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
  // Phase 4i: the iCal feed list is read only and the front desk may still pull a feed by hand
  // (R7); the background pulls stop in safe mode (owner decision 3, IcalSyncScheduler).
  // ical.manage and ical.convert stay blocked.
  'ical.view',
  'ical.refresh',
]);
