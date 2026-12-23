// Texts and types of card payment links (Task 14), apart from messages.ts and
// types.ts so parallel tasks do not share them.

export type CardLinkStatus = 'pending' | 'paid' | 'failed' | 'expired';

export interface CardLink {
  id: string;
  stayId: string;
  status: CardLinkStatus;
  amountMinor: number;
  expiresAt: string;
  createdAt: string;
  decidedAt: string | null;
  paymentId: string | null;
  problem: 'reservation_cancelled' | 'folio_closed' | 'amount_mismatch' | 'link_voided' | null;
}

export const CARD_LINK_TEXT = {
  heading: 'Plaćanje karticom',
  send: 'Pošalji link za plaćanje karticom',
  resend: 'Pošalji novi link',
  pending: 'Link je poslat gostu i čeka uplatu',
  paid: 'Plaćeno karticom',
  failed: 'Plaćanje nije uspelo.',
  expired: 'Link je istekao bez uplate.',
  noGuarantee: 'Neuspeh ne potvrđuje garanciju; pošaljite novi link.',
  reservation_cancelled: 'Uplata za otkazanu rezervaciju. Povraćaj se ne radi automatski.',
  folio_closed: 'Uplata je stigla, ali je folio boravka zatvoren; evidentirajte je ručno.',
  link_voided: 'Gost je platio link koji je u međuvremenu poništen (promena datuma, otkazivanje, nedolazak ili istek roka). Uplata je proknjižena, ali iznos možda ne odgovara onome što se sada duguje; proverite folio i, ako treba, vratite razliku.',
  amount_mismatch: 'Hub je javio drugi iznos od iznosa linka, pa uplata nije proknjižena. Proverite iznos kod platnog servisa i evidentirajte je ručno.',
} as const;
