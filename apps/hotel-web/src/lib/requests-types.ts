// Booking requests from the hub and the online booking settings
// (hotel-api src/booking-requests: BookingRequestView, BookingRequestList, OnlineSettings).

export type RequestStatus = 'new' | 'confirmed' | 'offered_alternative' | 'declined' | 'expired';
export type Guarantee = 'pay_at_hotel' | 'card_link' | 'bank_transfer';
export const GUARANTEES: Guarantee[] = ['pay_at_hotel', 'card_link', 'bank_transfer'];

export interface BookingRequestView {
  id: string;
  source: 'website' | 'widget' | 'api';
  guest: { firstName: string; lastName: string; email: string; phone?: string };
  language: string;
  unitTypeId: string | null;
  unitTypeName: string | null;
  unitId: string | null;
  unitName: string | null;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  note: string | null;
  quotedTotalMinor: number | null;
  /** Null until confirmed. */
  bookedTotalMinor: number | null;
  /** The booked total is not the one the guest saw online. */
  priceDiffers: boolean;
  status: RequestStatus;
  reservationId: string | null;
  reservationNumber: string | null;
  guarantee: Guarantee | null;
  receivedAt: string;
  decidedAt: string | null;
  waitingMinutes: number;
  /** Null once decided. */
  stillAvailable: boolean | null;
}

export interface BookingRequestList {
  requests: BookingRequestView[];
  replyHours: number;
  guaranteeOptions: Guarantee[];
  /** The active online rate plan: the confirm's default. */
  publicRatePlanId: string | null;
}

export interface OnlineSettings {
  guaranteeOptions: Guarantee[];
  requestReplyHours: number;
  requestExpireHours: number;
  allowedOrigins: string[];
  publicKey: string | null;
}
