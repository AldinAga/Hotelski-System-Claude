// The one place for what a guest reads when the hotel's licence closes a service (expired, suspended, revoked or the
// module off): the hub answers all of them the same way (403 module_not_licensed or licence: 'expired'). Nothing about
// the licence itself reaches the guest, only that the service is not available and whom to ask. The portal, the
// payment page and the booking page take their sentence from here.

// Typed as plain strings, not `as const`: the literal types of sr and en differ, and TEXT[lang] would no longer be
// assignable to the page's `Text` type (the build failed on b/[publicKey]/page.tsx).
export const GUEST_UNAVAILABLE: Record<'sr' | 'en', { portal: string; booking: string }> = {
  sr: {
    /** Online check-in and card payment (the guest portal and the payment page). */
    portal: 'Plaćanje i prijava trenutno nisu dostupni. Javite se hotelu.',
    booking: 'Online rezervacije trenutno nisu dostupne. Javite se hotelu telefonom ili e-poštom.',
  },
  en: {
    portal: 'Payment and check-in are not available right now. Please contact the hotel.',
    booking: 'Online booking is not available right now. Please contact the hotel by phone or e-mail.',
  },
};
